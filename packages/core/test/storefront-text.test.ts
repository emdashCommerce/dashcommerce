/**
 * Storefront text registry: defaults, interpolation, validation, KV load.
 */

import { describe, expect, it } from "bun:test";
import {
	STOREFRONT_TEXT_DEFAULTS,
	STOREFRONT_TEXT_GROUPS,
	STOREFRONT_TEXT_KEYS,
	interpolate,
	parseStorefrontText,
	t,
	validateStorefrontText,
} from "../src/astro/storefront-text";
import {
	clearStorefrontTextCache,
	loadStorefrontTextOverrides,
} from "../src/astro/storefront-text-load";
import { SETTINGS_KEYS, validateSettingsKey } from "../src/settings/schema";

describe("storefront text registry", () => {
	it("has unique keys across groups", () => {
		const keys = STOREFRONT_TEXT_GROUPS.flatMap((g) => g.keys.map((k) => k.key));
		expect(new Set(keys).size).toBe(keys.length);
		expect(STOREFRONT_TEXT_KEYS.size).toBe(keys.length);
		expect(Object.keys(STOREFRONT_TEXT_DEFAULTS).length).toBe(keys.length);
	});

	it("groups the merchant-facing sections", () => {
		expect(STOREFRONT_TEXT_GROUPS.map((g) => g.id)).toEqual([
			"header",
			"footer",
			"product",
			"cart",
			"checkout",
			"account",
			"emails",
			"empty",
		]);
	});
});

describe("t()", () => {
	it("returns the English default when there is no override", () => {
		expect(t("product.addToCart")).toBe("Add to cart");
		expect(t("product.addToCart", {})).toBe("Add to cart");
		expect(t("product.addToCart", null)).toBe("Add to cart");
	});

	it("uses a merchant override when present", () => {
		expect(t("product.addToCart", { "product.addToCart": "Add to bag" })).toBe("Add to bag");
	});

	it("fills {name} placeholders", () => {
		expect(interpolate("Hi {name}", { name: "Ada" })).toBe("Hi Ada");
		expect(t("product.notAvailable", {}, { cc: "KES" })).toBe("Not available in KES.");
		expect(t("product.notAvailable", { "product.notAvailable": "No price in {cc}" }, { cc: "NGN" })).toBe(
			"No price in NGN",
		);
	});

	it("leaves unknown placeholders and unknown keys as-is", () => {
		expect(interpolate("Hi {name}", {})).toBe("Hi {name}");
		expect(t("not.a.key")).toBe("not.a.key");
	});
});

describe("parse and validate", () => {
	it("drops unknown keys and non-strings from parse", () => {
		expect(parseStorefrontText({ "product.addToCart": "Bag", junk: "x", n: 1 })).toEqual({
			"product.addToCart": "Bag",
		});
		expect(parseStorefrontText(null)).toEqual({});
		expect(parseStorefrontText("nope")).toEqual({});
	});

	it("rejects unknown keys on POST", () => {
		expect(validateStorefrontText({ nope: "x" }).ok).toBe(false);
		expect(validateStorefrontText({ "product.addToCart": "Bag" })).toEqual({
			ok: true,
			value: { "product.addToCart": "Bag" },
		});
		expect(validateStorefrontText({})).toEqual({ ok: true, value: {} });
	});

	it("accepts storefrontText through the settings schema", () => {
		expect(SETTINGS_KEYS).toContain("storefrontText");
		const ok = validateSettingsKey("storefrontText", { "header.cart": "Basket" });
		expect(ok.ok).toBe(true);
		const bad = validateSettingsKey("storefrontText", { unknown: "x" });
		expect(bad.ok).toBe(false);
	});
});

describe("loadStorefrontTextOverrides", () => {
	it("reads a custom reader without caching, and falls back to empty", async () => {
		clearStorefrontTextCache();
		const overrides = await loadStorefrontTextOverrides(async () => ({
			"header.cart": "Basket",
			ignored: "nope",
		}));
		expect(overrides).toEqual({ "header.cart": "Basket" });
		const empty = await loadStorefrontTextOverrides(async () => undefined);
		expect(empty).toEqual({});
	});
});
