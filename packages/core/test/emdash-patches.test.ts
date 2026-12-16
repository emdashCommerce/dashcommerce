/**
 * Every shipped EmDash patch must keep the request-clone / raw Response
 * hunks and add the Postgres jsonb-safe PluginStorageRepository parse.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CORE_PATCHES = fileURLToPath(new URL("../patches", import.meta.url));
const ROOT_PATCHES = fileURLToPath(new URL("../../../patches", import.meta.url));
const JSONB_PARSE = 'typeof row.data === "string" ? JSON.parse(row.data) : row.data';

function patchFiles(dir: string): string[] {
	return readdirSync(dir)
		.filter((name) => name.startsWith("emdash@") && name.endsWith(".patch"))
		.sort();
}

describe("EmDash patches", () => {
	const coreFiles = patchFiles(CORE_PATCHES);
	const rootFiles = patchFiles(ROOT_PATCHES);

	test("root patches and core shipped patches are the same set", () => {
		expect(rootFiles).toEqual(coreFiles);
		expect(coreFiles.length).toBeGreaterThan(0);
	});

	test.each(coreFiles)("%s matches the root copy and includes the jsonb parse", (name) => {
		const core = readFileSync(join(CORE_PATCHES, name), "utf8");
		const root = readFileSync(join(ROOT_PATCHES, name), "utf8");
		expect(core).toBe(root);
		expect(core).toContain(JSONB_PARSE);
		expect(core).toContain(
			name === "emdash@1.8.0.patch"
				? "readRequestText(request.clone(), UNDECLARED_PLUGIN_ROUTE_BODY_BYTES)"
				: "request.clone().json()",
		);
		expect(core).toMatch(/result\.data\.clone === "function"/);
		expect(core).toContain("PluginStorageRepository");
		expect(core).toContain("dist/context-");
	});

	test("1.7.1 and 1.5.0 retarget the hashed context chunk", () => {
		expect(readFileSync(join(CORE_PATCHES, "emdash@1.7.1.patch"), "utf8")).toContain(
			"dist/context-CW5jTXuM.mjs",
		);
		expect(readFileSync(join(CORE_PATCHES, "emdash@1.5.0.patch"), "utf8")).toContain(
			"dist/context-C3OZjexd.mjs",
		);
	});
});
