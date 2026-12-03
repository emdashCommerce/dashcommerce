import { describe, expect, it } from "bun:test";
import { intervalLabel } from "../src/subscriptions/interval-label";

describe("intervalLabel", () => {
	it("names a single period without a count", () => {
		expect(intervalLabel("month")).toBe("month");
		expect(intervalLabel("month", 1)).toBe("month");
	});

	it("puts the count in front and makes the period plural", () => {
		expect(intervalLabel("month", 3)).toBe("3 months");
		expect(intervalLabel("week", 2)).toBe("2 weeks");
	});
});
