/**
 * Storefront currency picker: while the cart has items the picker is locked
 * (the cart route won't switch a cart's currency), and it says why next to
 * the picker, not only in a tooltip.
 */

import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import CurrencySwitcherIsland, {
	CURRENCY_LOCKED_HINT,
} from "../src/astro/islands/CurrencySwitcherIsland";

const islandSource = () =>
	Bun.file(new URL("../src/astro/islands/CurrencySwitcherIsland.tsx", import.meta.url)).text();
const componentSource = () =>
	Bun.file(new URL("../src/astro/components/CurrencySwitcher.astro", import.meta.url)).text();

describe("currency picker hint", () => {
	it("tells the shopper how to unlock the picker", () => {
		expect(CURRENCY_LOCKED_HINT).toBe("Empty your cart to change currency.");
	});

	it("shows no hint and an enabled picker before the cart has items", () => {
		const html = renderToString(
			createElement(CurrencySwitcherIsland, { currencies: ["KES", "USD"], current: "KES" }),
		);
		expect(html).toContain("<select");
		expect(html).not.toContain("disabled");
		expect(html).not.toContain(CURRENCY_LOCKED_HINT);
		expect(html).not.toContain("aria-describedby");
	});

	it("shows the hint beside a locked picker and points the picker at it", async () => {
		const source = await islandSource();
		expect(source).toContain("disabled={pending || cartHasItems}");
		expect(source).toContain(
			'aria-describedby={cartHasItems ? "dc-currency-switcher-hint" : undefined}',
		);
		expect(source).toContain('<span id="dc-currency-switcher-hint"');
		expect(source).toContain("{lockedHint}");
	});

	it("draws the hint in the picker's own colour, so it reads on any header", async () => {
		const css = await componentSource();
		const rule = css.slice(css.indexOf(".dc-currency-switcher__hint {"));
		expect(rule.slice(0, rule.indexOf("}"))).toContain("color: inherit;");
	});

	it("hides the hint visually on phones but keeps it for screen readers", async () => {
		const css = await componentSource();
		const phones = css.slice(css.indexOf("@media (max-width: 600px)"));
		const rule = phones.slice(phones.indexOf(".dc-currency-switcher__hint {"));
		const body = rule.slice(0, rule.indexOf("}"));
		expect(body).toContain("clip-path: inset(50%);");
		expect(body).toContain("position: absolute;");
		// Not display:none or visibility:hidden, which would also hide it from
		// screen readers and empty the select's aria-describedby.
		expect(body).not.toContain("display: none");
		expect(body).not.toContain("visibility: hidden");
	});
});
