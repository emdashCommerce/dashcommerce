/**
 * Admin list pages (orders, customers, reviews): a list that failed to load
 * shows its error, not "No orders yet" as well.
 */

import { describe, expect, it } from "bun:test";
import { listBody } from "../src/admin/hooks/useListControls";

describe("list page body", () => {
	it("shows no empty state when the load failed", () => {
		expect(listBody({ itemCount: 0, loading: false, error: "Insufficient permissions" })).toBe(
			"none",
		);
	});

	it("shows the empty state only for a list that loaded empty", () => {
		expect(listBody({ itemCount: 0, loading: false, error: null })).toBe("empty");
		expect(listBody({ itemCount: 0, loading: true, error: null })).toBe("list");
	});

	it("keeps the rows already loaded when a later page fails", () => {
		expect(listBody({ itemCount: 3, loading: false, error: "Network error" })).toBe("list");
	});

	it("the orders, customers and reviews pages use it", async () => {
		for (const page of ["OrdersPage", "CustomersPage", "ReviewsPage"]) {
			const source = await Bun.file(
				new URL(`../src/admin/pages/${page}.tsx`, import.meta.url),
			).text();
			expect(source).toContain("listBody({ itemCount: items.length, loading, error })");
			expect(source).not.toContain("items.length === 0 && !loading ?");
		}
	});
});
