import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { money, zero } from "../src/money";
import { createOrderFromPaymentIntent } from "../src/orders/create";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { CartState, Order, StockLevel } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

function trackStock(
	ctx: PluginContext,
	getCol: (name: string) => Map<string, Record<string, unknown>>,
	start: number,
) {
	const data: Record<string, unknown> = {
		title: "Matchday ticket",
		type: "simple",
		prices: { KES: { amount: 150000 } },
		virtual: true,
		manage_stock: true,
		stock_quantity: start,
	};
	(ctx as unknown as { content: unknown }).content = {
		async get(collection: string, id: string) {
			return collection === "products" && id === "prod_ticket"
				? { id, status: "published", data, updatedAt: "2026-01-01T00:00:00Z" }
				: null;
		},
	};
	return {
		onHand: () => {
			const row = getCol("stock_levels").get("p:prod_ticket") as StockLevel | undefined;
			return row?.onHand ?? (data.stock_quantity as number);
		},
		setOnHand: (n: number) => {
			getCol("stock_levels").set("p:prod_ticket", {
				productId: "prod_ticket",
				onHand: n,
				baseline: start,
				rev: 1,
				updatedAt: new Date().toISOString(),
			});
		},
	};
}

function cart(): CartState {
	const kes = (amount: number) => money("KES", amount);
	const address = {
		firstName: "Ada",
		lastName: "Lovelace",
		line1: "Ngong Road",
		city: "Nairobi",
		country: "KE",
		postalCode: "00100",
	};
	return {
		sessionId: "sess_hold",
		currency: "KES",
		customerEmail: "ada@example.com",
		billingAddress: address,
		shippingAddress: address,
		items: [
			{
				lineId: "line_1",
				productId: "prod_ticket",
				quantity: 1,
				title: "Matchday ticket",
				isDigital: true,
				unitPrice: kes(150000),
				lineSubtotal: kes(150000),
			},
		],
		coupons: [],
		taxLines: [],
		subtotal: kes(150000),
		discountTotal: zero("KES"),
		shippingTotal: zero("KES"),
		taxTotal: zero("KES"),
		total: kes(150000),
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	};
}

function pi(id: string) {
	return {
		id,
		amount: 150000,
		amount_received: 150000,
		currency: "kes",
		status: "succeeded" as const,
		receipt_email: "ada@example.com",
		metadata: { orderDraftId: `draft_${id}` },
	};
}

describe("paid order after sell-out", () => {
	it("stays on-hold and withholds download grants", async () => {
		const { ctx, getCol } = makeRouteContext({});
		trackStock(ctx, getCol, 0);
		const { order } = await createOrderFromPaymentIntent(ctx, {
			paymentIntent: pi("pi_oversold"),
			cartSnapshot: cart(),
			orderDraftId: "draft_pi_oversold",
		});
		expect(order.status).toBe("on-hold");
		expect(order.metadata?.stockOversold).toBe(true);
		expect(getCol("download_grants").size).toBe(0);
		expect(getCol("stock_levels").size).toBe(0);
	});

	it("staff retry after replenishment debits remaining units and leaves the order processing", async () => {
		const { ctx, getCol } = makeRouteContext({});
		const stock = trackStock(ctx, getCol, 0);
		const { order } = await createOrderFromPaymentIntent(ctx, {
			paymentIntent: pi("pi_retry"),
			cartSnapshot: cart(),
			orderDraftId: "draft_pi_retry",
		});
		expect(order.status).toBe("on-hold");

		const blocked = await adminApiRoutes["admin/orders/status"].handler(
			{
				request: new Request(`http://test/admin/orders/status?id=${order.id}`, {
					method: "POST",
				}),
				input: { status: "processing" },
			} as RouteContext,
			ctx,
		);
		expect(blocked.status).toBe(409);
		expect((getCol("orders").get(order.id) as unknown as Order).status).toBe("on-hold");

		stock.setOnHand(5);
		const ok = await adminApiRoutes["admin/orders/status"].handler(
			{
				request: new Request(`http://test/admin/orders/status?id=${order.id}`, {
					method: "POST",
				}),
				input: { status: "processing" },
			} as RouteContext,
			ctx,
		);
		expect(ok.status).toBe(200);
		const moved = getCol("orders").get(order.id) as unknown as Order;
		expect(moved.status).toBe("processing");
		expect(moved.metadata?.stockOversold).toBeUndefined();
		expect(stock.onHand()).toBe(4);
		const ledger = Array.from(getCol("inventory_ledger").values()) as Array<{
			reason: string;
			delta: number;
		}>;
		expect(ledger.some((e) => e.reason === "order_paid" && e.delta === -1)).toBe(true);

		const again = await adminApiRoutes["admin/orders/status"].handler(
			{
				request: new Request(`http://test/admin/orders/status?id=${order.id}`, {
					method: "POST",
				}),
				input: { status: "processing" },
			} as RouteContext,
			ctx,
		);
		expect(again.status).toBe(200);
		expect(stock.onHand()).toBe(4);
	});

	it("sets stockOversold when payment already mismatched, then staff can release after restock", async () => {
		const { ctx, getCol } = makeRouteContext({});
		const stock = trackStock(ctx, getCol, 0);
		const { order } = await createOrderFromPaymentIntent(ctx, {
			paymentIntent: {
				...pi("pi_mismatch_oversold"),
				amount_received: 149000,
			},
			cartSnapshot: cart(),
			orderDraftId: "draft_pi_mismatch_oversold",
		});
		expect(order.status).toBe("on-hold");
		expect(order.metadata?.stockOversold).toBe(true);
		expect(order.metadata?.paymentAmountMismatch).toBe(true);
		expect(getCol("download_grants").size).toBe(0);

		stock.setOnHand(5);
		const ok = await adminApiRoutes["admin/orders/status"].handler(
			{
				request: new Request(`http://test/admin/orders/status?id=${order.id}`, {
					method: "POST",
				}),
				input: { status: "processing" },
			} as RouteContext,
			ctx,
		);
		expect(ok.status).toBe(200);
		const moved = getCol("orders").get(order.id) as unknown as Order;
		expect(moved.status).toBe("processing");
		expect(moved.metadata?.stockOversold).toBeUndefined();
		expect(moved.metadata?.paymentAmountMismatch).toBe(true);
		expect(stock.onHand()).toBe(4);
	});
});
