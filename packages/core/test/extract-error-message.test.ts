/**
 * Storefront islands must never pass a raw `{ code, message }` API error
 * into React state or JSX (minified React error #31).
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractErrorMessage } from "../src/astro/extract-error-message";

const fallback = "Could not add to cart (503)";
const ISLANDS = new URL("../src/astro/islands/", import.meta.url);

function islandSource(name: string): string {
	return readFileSync(fileURLToPath(new URL(name, ISLANDS)), "utf8");
}

describe("extractErrorMessage", () => {
	it("returns a plain string", () => {
		expect(extractErrorMessage("Not enough stock", fallback)).toBe("Not enough stock");
		expect(extractErrorMessage("  ", fallback)).toBe(fallback);
	});

	it("reads { message } payloads, including EmDash { code, message }", () => {
		expect(
			extractErrorMessage(
				{ code: "STORAGE_INDEXES_NOT_READY", message: "Plugin storage indexes are not ready" },
				fallback,
			),
		).toBe("Plugin storage indexes are not ready");
	});

	it("reads { error: string } and { error: { message } } response bodies", () => {
		expect(extractErrorMessage({ error: "Cart is empty" }, fallback)).toBe("Cart is empty");
		expect(
			extractErrorMessage(
				{
					success: false,
					error: {
						code: "STORAGE_INDEXES_NOT_READY",
						message: "Plugin storage indexes are not ready",
					},
				},
				fallback,
			),
		).toBe("Plugin storage indexes are not ready");
	});

	it("reads Error instances and falls back when nothing usable is present", () => {
		expect(extractErrorMessage(new Error("Network error"), fallback)).toBe("Network error");
		expect(extractErrorMessage({ success: false }, fallback)).toBe(fallback);
		expect(extractErrorMessage({ error: { code: "STORAGE_INDEXES_NOT_READY" } }, fallback)).toBe(
			fallback,
		);
		expect(extractErrorMessage(null, fallback)).toBe(fallback);
		expect(extractErrorMessage(undefined, fallback)).toBe(fallback);
	});
});

const STOREFRONT_ISLANDS = [
	"AddToCartIsland.tsx",
	"CartDrawerIsland.tsx",
	"CartPageIsland.tsx",
	"CheckoutFormIsland.tsx",
	"CheckoutSidebarIsland.tsx",
	"CouponBox.tsx",
	"CurrencySwitcherIsland.tsx",
	"ReviewFormIsland.tsx",
	"SubscriptionPortalIsland.tsx",
] as const;

describe("storefront islands pass API errors through extractErrorMessage", () => {
	for (const name of STOREFRONT_ISLANDS) {
		it(`${name} extracts a string before setError`, () => {
			const src = islandSource(name);
			expect(src).toContain('from "../extract-error-message"');
			expect(src).toContain("extractErrorMessage(");
			expect(src).not.toMatch(/setError\(\s*(?:body|json)\.error\b/);
			expect(src).not.toMatch(/setError\(\s*\("error" in body && body\.error\)/);
		});
	}
});
