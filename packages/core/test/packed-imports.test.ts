/**
 * Published package files must not relative-import modules that npm pack
 * omits. The 0.6.0 tarball shipped `src/astro` as source, and
 * `SubscriptionPortalIsland` imported `src/subscriptions/interval-label`,
 * which is not in `files` — Vite then failed for npm consumers.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	REPO_ROOT,
	assertPackedImports,
	publicPackageDirs,
	relativeImportSpecifiers,
	resolveAgainstPacked,
} from "../../../scripts/check-packed-imports";

describe("packed relative imports", () => {
	test("every relative import in a public package tarball resolves to a packed file", () => {
		expect(publicPackageDirs(REPO_ROOT).map((dir) => dir.slice(REPO_ROOT.length))).toContain(
			"/packages/core",
		);
		assertPackedImports(REPO_ROOT);
	}, 30_000);

	test("catches an island import that leaves the shipped src/astro tree", () => {
		const packed = new Set([
			"src/astro/islands/SubscriptionPortalIsland.tsx",
			"src/astro/interval-label.ts",
		]);
		expect(
			resolveAgainstPacked(
				"src/astro/islands/SubscriptionPortalIsland.tsx",
				"../interval-label",
				packed,
			),
		).toBe("src/astro/interval-label.ts");
		expect(
			resolveAgainstPacked(
				"src/astro/islands/SubscriptionPortalIsland.tsx",
				"../../subscriptions/interval-label",
				packed,
			),
		).toBeNull();
	});

	test("reads type-only and value relative imports", () => {
		expect(
			relativeImportSpecifiers(`
				import { intervalLabel } from "../interval-label";
				import type { OnPageCheckoutClient } from "../../payment-provider/types";
				export { intervalLabel } from "../astro/interval-label";
			`),
		).toEqual(["../interval-label", "../../payment-provider/types", "../astro/interval-label"]);
	});
});

describe("core storefront source stays inside src/astro", () => {
	test("SubscriptionPortalIsland imports intervalLabel from the shipped tree", async () => {
		const source = await Bun.file(
			join(REPO_ROOT, "packages/core/src/astro/islands/SubscriptionPortalIsland.tsx"),
		).text();
		expect(source).toContain('from "../interval-label"');
		expect(source).not.toContain("subscriptions/interval-label");
	});

	test("HostedCheckoutForm imports COUNTRY_TABLE from the shipped tree", async () => {
		const source = await Bun.file(
			join(REPO_ROOT, "packages/core/src/astro/components/HostedCheckoutForm.astro"),
		).text();
		expect(source).toContain('from "../countries"');
		expect(source).not.toContain("../data/countries");
	});

	test("islands do not import the server storefront-text loader", async () => {
		const glob = new Bun.Glob("packages/core/src/astro/islands/*.{ts,tsx}");
		for await (const file of glob.scan(REPO_ROOT)) {
			const source = await Bun.file(join(REPO_ROOT, file)).text();
			expect(source, file).not.toContain("storefront-text-load");
			expect(source, file).not.toContain('from "emdash"');
			expect(source, file).not.toContain("import(\"emdash\")");
		}
	});
});
