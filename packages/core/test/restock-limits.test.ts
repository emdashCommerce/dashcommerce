/**
 * Restock puts back only the stock an order still holds. Cancelling an order
 * and then refunding it with Restock, two partial refunds of one line, or
 * asking back more units than a line took must never add stock twice, and
 * a line that took no stock restocks nothing.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import sandbox from "../src/sandbox-entry";
import type { CartState, Order } from "../src/types";
import {
	ADMIN_USER,
	deliverWebhook,
	liveStock,
	makeRouteContext,
	ticketCart,
} from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const kes = (amount: number) => ({ amount, currency: "KES" });

/** One club mug (stock 5) with free courier delivery in Kenya. */
function mugCart(sessionId: string): CartState {
	const line = {
		lineId: "line_1",
		productId: "prod_mug",
		quantity: 1,
		title: "Club mug",
		isDigital: false,
		unitPrice: kes(80000),
		lineSubtotal: kes(80000),
	};
	return {
		...ticketCart(sessionId),
		items: [line],
		shippingMethod: { id: "ship_free", label: "Courier", amount: kes(0) },
		subtotal: kes(80000),
		total: kes(80000),
	} as unknown as CartState;
}

async function startMugCheckout(ctx: PluginContext, sessionId: string): Promise<string> {
	await ctx.kv.set(`cart:${sessionId}`, mugCart(sessionId));
	const routeCtx = {
		...ctx,
		request: new Request("http://test/checkout/create-session", {
			method: "POST",
			headers: { Cookie: `dashcommerce_sid=${sessionId}` },
		}),
		input: {},
	} as unknown as RouteContext;
	const res = (await sandbox.routes["checkout/create-session"].handler(routeCtx, ctx)) as Response;
	const body = (await res.json()) as { orderDraftId?: string; error?: string };
	if (!body.orderDraftId) throw new Error(`create-session failed: ${body.error ?? res.status}`);
	return body.orderDraftId;
}

function paid(orderDraftId: string, n: number): string {
	return JSON.stringify({
		id: `evt_${n}`,
		type: "charge.succeeded",
		orderDraftId,
		paymentReference: `pay_${n}`,
		amount: 80000,
		currency: "KES",
		email: "supporter@example.com",
	});
}

/** One paid checkout for a club mug: returns its order. */
async function paidOrder() {
	registerPaymentProvider(createMockPaymentProvider());
	const h = makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:checkoutMode": "hosted",
		"settings:mockSecretKey": "mock-secret-key",
		"settings:mockWebhookSecret": "test-secret",
	});
	h.getCol("shipping_zones").set("zone_ke", {
		id: "zone_ke",
		name: "Kenya",
		locations: [{ country: "KE" }],
		order: 0,
	});
	h.getCol("shipping_methods").set("ship_free", {
		id: "ship_free",
		zoneId: "zone_ke",
		type: "flat_rate",
		title: "Courier",
		enabled: true,
		config: { type: "flat_rate", amount: kes(0) },
		order: 0,
	});
	const draft = await startMugCheckout(h.ctx, "sess_restock");
	const headers = { "x-mock-signature": "signed" };
	expect((await deliverWebhook(h.ctx, paid(draft, 1), headers)).status).toBe(200);

	const [entry] = [...h.getCol("orders").entries()];
	const order = { ...(entry?.[1] as unknown as Order), id: entry?.[0] as string };
	expect(order.status).toBe("processing");
	expect(await liveStock(h.ctx, "prod_mug")).toBe(4);
	return { ...h, order };
}

async function admin(
	ctx: PluginContext,
	route: keyof typeof adminApiRoutes,
	id: string,
	input: unknown,
) {
	const routeCtx = {
		request: new Request(`http://test/${route}?id=${id}`, { method: "POST" }),
		input,
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const res = (await adminApiRoutes[route].handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("restock is clamped to the stock the order still holds", () => {
	function mugLine(
		getCol: (name: string) => Map<string, Record<string, unknown>>,
		orderId: string,
	) {
		const entry = [...getCol("order_items").entries()].find(([, it]) => it.orderId === orderId);
		if (!entry) throw new Error("no order item");
		return entry[0];
	}

	it("a refund with Restock after a cancel puts nothing back twice", async () => {
		const { ctx, order, getCol } = await paidOrder();
		await admin(ctx, "admin/orders/status", order.id, { status: "cancelled" });
		expect(await liveStock(ctx, "prod_mug")).toBe(5);

		const res = await admin(ctx, "admin/orders/refund", order.id, {
			amount: 80000,
			currency: "KES",
			restock: true,
			lineItemRefunds: [
				{ orderItemId: mugLine(getCol, order.id), quantity: 1, amount: 80000, currency: "KES" },
			],
		});
		expect(res.status).toBe(200);
		expect(await liveStock(ctx, "prod_mug")).toBe(5);
	});

	it("a full refund with Restock items after a cancel puts nothing back twice", async () => {
		const { ctx, order } = await paidOrder();
		await admin(ctx, "admin/orders/status", order.id, { status: "cancelled" });
		expect(await liveStock(ctx, "prod_mug")).toBe(5);

		// The admin's toggle: no chosen lines, the whole balance.
		const res = await admin(ctx, "admin/orders/refund", order.id, {
			amount: 80000,
			currency: "KES",
			restock: true,
		});
		expect(res.status).toBe(200);
		expect(await liveStock(ctx, "prod_mug")).toBe(5);
	});

	it("two partial refunds with Restock put back only what the order took", async () => {
		const { ctx, order, getCol } = await paidOrder();
		const line = mugLine(getCol, order.id);
		for (const n of [1, 2]) {
			const res = await admin(ctx, "admin/orders/refund", order.id, {
				amount: 40000,
				currency: "KES",
				restock: true,
				lineItemRefunds: [{ orderItemId: line, quantity: 1, amount: 40000, currency: "KES" }],
				reason: `part ${n}`,
			});
			expect(res.status).toBe(200);
		}
		expect(await liveStock(ctx, "prod_mug")).toBe(5);
	});

	it("asking back more units than the line took restocks only those taken", async () => {
		const { ctx, order, getCol } = await paidOrder();
		const res = await admin(ctx, "admin/orders/refund", order.id, {
			amount: 80000,
			currency: "KES",
			restock: true,
			lineItemRefunds: [
				{ orderItemId: mugLine(getCol, order.id), quantity: 5, amount: 80000, currency: "KES" },
			],
		});
		expect(res.status).toBe(200);
		expect(await liveStock(ctx, "prod_mug")).toBe(5);
	});

	it("an untracked line restocks nothing", async () => {
		const { ctx, order, getCol } = await paidOrder();
		// As for an untracked or digital product: the order took no stock.
		getCol("inventory_ledger").clear();
		const before = await liveStock(ctx, "prod_mug");
		const res = await admin(ctx, "admin/orders/refund", order.id, {
			amount: 80000,
			currency: "KES",
			restock: true,
			lineItemRefunds: [
				{ orderItemId: mugLine(getCol, order.id), quantity: 1, amount: 80000, currency: "KES" },
			],
		});
		expect(res.status).toBe(200);
		expect(await liveStock(ctx, "prod_mug")).toBe(before);
	});
});
