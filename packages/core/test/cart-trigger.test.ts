/**
 * Header cart button: stays on one line in any header, and on phones shows
 * an icon and the count instead of the word.
 */

import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import CartDrawerIsland from "../src/astro/islands/CartDrawerIsland";

const islandSource = () =>
	Bun.file(new URL("../src/astro/islands/CartDrawerIsland.tsx", import.meta.url)).text();

function ruleBody(css: string, selector: string, from = 0): string {
	const start = css.indexOf(`${selector} {`, from);
	expect(start).toBeGreaterThanOrEqual(0);
	return css.slice(start, css.indexOf("}", start));
}

describe("cart trigger", () => {
	it("renders an icon hidden from screen readers, the word and a named button", () => {
		const html = renderToString(createElement(CartDrawerIsland, { checkoutHref: "/checkout" }));
		expect(html).toContain('class="dc-cart-trigger"');
		expect(html).toContain('aria-label="Cart"');
		expect(html).toMatch(/<svg[^>]*class="dc-cart-trigger__icon"[^>]*aria-hidden="true"/);
		expect(html).toContain('<span class="dc-cart-trigger__label">Cart</span>');
	});

	it("never wraps", async () => {
		const css = await islandSource();
		const body = ruleBody(css, ".dc-cart-trigger");
		expect(body).toContain("white-space: nowrap;");
		expect(body).toContain("flex-shrink: 0;");
	});

	it("shows the icon instead of the word on phones", async () => {
		const css = await islandSource();
		const phones = css.indexOf("@media (max-width: 480px)");
		expect(phones).toBeGreaterThan(0);
		expect(ruleBody(css, ".dc-cart-trigger__icon")).toContain("display: none;");
		expect(ruleBody(css, ".dc-cart-trigger__icon", phones)).toContain("display: block;");
		expect(ruleBody(css, ".dc-cart-trigger__label", phones)).toContain("display: none;");
	});
});
