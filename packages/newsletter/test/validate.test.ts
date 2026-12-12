import { describe, expect, it } from "bun:test";
import { isHoneypotFilled, normalizeEmail, normalizeName, normalizeSource } from "../src/validate";

describe("normalizeEmail", () => {
	it("accepts a typical address and lowercases it", () => {
		expect(normalizeEmail("  Ada@Example.COM ")).toBe("ada@example.com");
	});

	it("rejects missing, empty, or oversized values", () => {
		expect(normalizeEmail(undefined)).toBeUndefined();
		expect(normalizeEmail("")).toBeUndefined();
		expect(normalizeEmail("not-an-email")).toBeUndefined();
		expect(normalizeEmail("a@")).toBeUndefined();
		expect(normalizeEmail(`${"a".repeat(250)}@b.co`)).toBeUndefined();
		expect(normalizeEmail("ada@ex..ample.com")).toBeUndefined();
	});
});

describe("normalizeName / normalizeSource", () => {
	it("trims names and sources", () => {
		expect(normalizeName("  Ada Lovelace  ")).toBe("Ada Lovelace");
		expect(normalizeSource(" footer ")).toBe("footer");
	});

	it("drops empty values", () => {
		expect(normalizeName("   ")).toBeUndefined();
		expect(normalizeSource("")).toBeUndefined();
	});
});

describe("isHoneypotFilled", () => {
	it("treats a filled website / _gotcha field as spam", () => {
		expect(isHoneypotFilled({ email: "ada@example.com", website: "http://spam" })).toBe(true);
		expect(isHoneypotFilled({ _gotcha: "bot" })).toBe(true);
		expect(isHoneypotFilled({ email: "ada@example.com", website: "" })).toBe(false);
		expect(isHoneypotFilled({ email: "ada@example.com" })).toBe(false);
	});
});
