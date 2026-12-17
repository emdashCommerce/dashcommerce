import { describe, expect, it } from "bun:test";
import { defineProductsCollection } from "../src/seed/products-collection";

// EmDash reads a field's starting value from `defaultValue`; a `default` key
// is dropped, so a new product starts with empty required selects.
describe("products collection field defaults", () => {
	const fields = defineProductsCollection().fields as Array<Record<string, unknown>>;
	const bySlug = new Map(fields.map((f) => [f.slug, f]));

	it("uses the key EmDash reads, never `default`", () => {
		expect(fields.filter((f) => "default" in f).map((f) => f.slug)).toEqual([]);
	});

	it("starts a new product as a simple, in-stock product", () => {
		expect(bySlug.get("type")?.defaultValue).toBe("simple");
		expect(bySlug.get("stock_status")?.defaultValue).toBe("instock");
		expect(bySlug.get("backorders")?.defaultValue).toBe("no");
		expect(bySlug.get("manage_stock")?.defaultValue).toBe(true);
	});
});
