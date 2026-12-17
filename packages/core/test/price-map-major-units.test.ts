import { describe, expect, it } from "bun:test";
import { inputToPrice, priceToInput } from "../src/admin/fields/PriceMapInput";

// The price box shows a currency symbol, so it takes a normal price (24.99)
// and the field still stores minor units (2499).
describe("price box units", () => {
	it("stores a typed price in minor units", () => {
		expect(inputToPrice(24, "USD")).toBe(2400);
		expect(inputToPrice(24.99, "USD")).toBe(2499);
		expect(inputToPrice(19.99, "GBP")).toBe(1999);
	});

	it("follows each currency's decimals", () => {
		expect(inputToPrice(1500, "JPY")).toBe(1500);
		expect(inputToPrice(1.234, "KWD")).toBe(1234);
	});

	it("shows a stored price as a normal price", () => {
		expect(priceToInput(2400, "USD")).toBe(24);
		expect(priceToInput(2499, "usd")).toBe(24.99);
		expect(priceToInput(1500, "JPY")).toBe(1500);
	});

	it("keeps an empty box empty", () => {
		expect(inputToPrice(undefined, "USD")).toBeUndefined();
		expect(priceToInput(undefined, "USD")).toBeNull();
	});
});
