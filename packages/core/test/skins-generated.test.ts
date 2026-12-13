/**
 * The built-in skins and core class list are generated from
 * docs/specs/skins and core's storefront components. Fail when the
 * committed files drift; regenerate with
 * `bun packages/core/scripts/generate-skins.ts`.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_ROOT, generateSkinFiles } from "../scripts/generate-skins";
import { BUILTIN_SKINS } from "../src/astro/skins-builtin.generated";
import { BUILTIN_SKIN_CSS } from "../src/skins/builtin-css.generated";
import { skinHash } from "../src/skins/validate";

describe("generated skin files", () => {
	it("match docs/specs/skins and core's components", async () => {
		const files = await generateSkinFiles();
		for (const [rel, content] of Object.entries(files)) {
			const committed = readFileSync(join(CORE_ROOT, rel), "utf8");
			expect({ file: rel, same: committed === content }).toEqual({ file: rel, same: true });
		}
	});

	it("ship calm, bold and precision with hashes of their served CSS", async () => {
		expect(BUILTIN_SKINS.map((s) => s.manifest.id)).toEqual(["calm", "bold", "precision"]);
		for (const s of BUILTIN_SKINS) {
			const css = BUILTIN_SKIN_CSS[s.manifest.id] ?? "";
			expect(s.hash).toBe(await skinHash(css));
			expect(s.size).toBe(new TextEncoder().encode(css).length);
		}
	});
});
