import { expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { adminApiRoutes } from "../src/routes/admin-api";

const route = { request: new Request("https://shop.example/widgets") } as RouteContext;

it("pages paid orders, subtracts refunds, and keeps revenue in the charged currency", async () => {
	const date = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
	const order = (currency: string, paid: number, refunded: number, paidAt?: string) => ({
		data: {
			currency,
			paidAt,
			createdAt: date(paidAt ? 45 : 3),
			paidTotal: { amount: paid },
			refundedTotal: { amount: refunded },
		},
	});
	const ctx = {
		storage: {
			orders: {
				async query({
					where,
					cursor,
				}: { where: { paidAt: unknown; paymentStatus: { in: string[] } }; cursor?: string }) {
					expect(where.paymentStatus.in).toContain("partially-refunded");
					if (where.paidAt === null) {
						return { items: [order("KES", 400, 0)], hasMore: false };
					}
					if (cursor === "next") {
						return { items: [order("KES", 1000, 0, date(12))], hasMore: false };
					}
					return {
						items: [order("KES", 1500, 600, date(2)), order("USD", 200, 0, date(1))],
						hasMore: true,
						cursor: "next",
					};
				},
			},
		},
	} as unknown as PluginContext;

	const response = await adminApiRoutes["admin/widgets/revenue-snapshot"].handler(route, ctx);
	expect(await response.json()).toEqual({
		sevenDay: { KES: 1300, USD: 200 },
		thirtyDay: { KES: 2300, USD: 200 },
	});
});

it("returns the full past-due count while limiting the preview", async () => {
	const ctx = {
		storage: {
			subscriptions: {
				async count(where: Record<string, string>) {
					expect(where).toEqual({ status: "past_due" });
					return 64;
				},
				async query({ limit }: { limit: number }) {
					expect(limit).toBe(5);
					return { items: [{ id: "sub-1", data: { status: "past_due" } }] };
				},
			},
		},
	} as unknown as PluginContext;
	const response = await adminApiRoutes["admin/widgets/failed-subscriptions"].handler(route, ctx);
	expect(await response.json()).toEqual({
		count: 64,
		items: [{ id: "sub-1", status: "past_due" }],
	});
});
