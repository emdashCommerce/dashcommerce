/**
 * Storefront header on phones and tablets: the currency picker shrinks to its
 * select and the cart stays on screen, with items in the cart or not.
 */

import { describe, expect, test } from "bun:test";

const header = () => Bun.file(new URL("../src/components/Header.astro", import.meta.url)).text();

function mediaBlock(css: string, query: string): string {
	const start = css.indexOf(`@media (${query})`);
	expect(start).toBeGreaterThanOrEqual(0);
	// Up to the next top-level @media (or the end of the style block).
	const next = css.indexOf("\n  @media", start + 1);
	return css.slice(start, next === -1 ? css.indexOf("</style>") : next);
}

describe("header actions", () => {
	test("targets the class the currency island renders, not a stale one", async () => {
		const src = await header();
		expect(src).not.toContain("emdash-currency-label");
		const narrow = mediaBlock(src, "max-width: 1100px");
		expect(narrow).toContain(":global(.dc-currency-switcher__label) { display: none; }");
	});

	test("keeps the locked hint for screen readers instead of as text in the row", async () => {
		const narrow = mediaBlock(await header(), "max-width: 1100px");
		const rule = narrow.slice(narrow.indexOf(":global(.dc-currency-switcher__hint) {"));
		const body = rule.slice(0, rule.indexOf("}"));
		expect(body).toContain("clip-path: inset(50%);");
		expect(body).not.toContain("display: none");
	});

	test("the menu button and the actions don't shrink; a long shop name does", async () => {
		const src = await header();
		expect(src).toMatch(/\.nav-trigger,\s*\.header-actions \{ flex-shrink: 0; \}/);
		const phones = mediaBlock(src, "max-width: 480px");
		expect(phones).toContain(".header-row .logo { flex-shrink: 1; min-width: 0; }");
		expect(phones).toContain("text-overflow: ellipsis;");
	});
});
