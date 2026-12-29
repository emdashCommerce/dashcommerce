import { describe, expect, it } from "bun:test";
import { adminApiRoutes } from "../src/routes/admin-api";
import { accountsHarness } from "./helpers/accounts-harness";

/** More than one storage page: a query returns at most 100 rows. */
const COUNT = 230;
const usd = (amount: number) => ({ currency: "USD", amount });

function busyStore() {
	const h = accountsHarness();
	for (let n = 0; n < COUNT; n++) {
		h.getCol("orders").set(`ord_${n}`, {
			paymentStatus: "paid",
			currency: "USD",
			createdAt: "2026-04-01T10:00:00.000Z",
			paidTotal: usd(100),
		});
		h.getCol("order_items").set(`item_${n}`, {
			orderId: `ord_${n}`,
			productId: "prod_tee",
			name: "Tee",
			quantity: 2,
			total: usd(100),
		});
		h.getCol("customers").set(`cus_${n}`, { email: `${n}@example.com`, totalSpent: { USD: n } });
		h.getCol("subscriptions").set(`sub_${n}`, {
			status: "active",
			interval: "month",
			intervalCount: 1,
			unitAmount: usd(100),
			quantity: 1,
			currency: "USD",
		});
	}
	return async (route: keyof typeof adminApiRoutes, query = "") => {
		const res = await h.call(adminApiRoutes[route] as Parameters<typeof h.call>[0], { query });
		expect(res.status).toBe(200);
		return res.json();
	};
}

describe("reports in a store with more than one page of orders", () => {
	const report = busyStore();

	it("adds up every paid order", async () => {
		expect(await report("admin/reports/revenue", "?groupBy=month&to=2026-12-31")).toEqual({
			groupBy: "month",
			series: [{ bucket: "2026-04", currencies: { USD: COUNT * 100 } }],
		});
	});

	it("adds up every order's items", async () => {
		const { items } = (await report("admin/reports/top-products", "?to=2026-12-31")) as {
			items: { units: number; revenue: number }[];
		};
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ units: COUNT * 2, revenue: COUNT * 100 });
	});

	it("finds the top customer among all of them", async () => {
		const { items } = (await report("admin/reports/top-customers", "?limit=1")) as {
			items: { id: string }[];
		};
		expect(items.map(({ id }) => id)).toEqual([`cus_${COUNT - 1}`]);
	});

	it("lists no customers for a negative limit", async () => {
		expect(await report("admin/reports/top-customers", "?limit=-5")).toEqual({ items: [] });
	});

	it("counts every active subscription", async () => {
		expect(await report("admin/reports/mrr")).toEqual({ mrr: { USD: COUNT * 100 } });
	});
});
