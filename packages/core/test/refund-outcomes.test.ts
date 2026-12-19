/**
 * The admin refund route tells three outcomes apart:
 *   - recorded (200): the provider returned a refund;
 *   - refused (422 REFUND_REFUSED): nothing was refunded, so the card unlocks;
 *   - unconfirmed (409 REFUND_UNCONFIRMED): the outcome isn't known, so the
 *     order is held on the server until that same refund is checked.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { recordRefundFromWebhook } from "../src/orders/refund";
import {
	type PaymentProvider,
	RefundRefusedError,
	createMockPaymentProvider,
	isRefundRefusedError,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { Order } from "../src/types";
import {
	ADMIN_USER,
	EDITOR_USER,
	deliverWebhook,
	makeRouteContext,
	startCheckout,
} from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const settings = {
	"settings:paymentProvider": "acme",
	"settings:checkoutMode": "hosted",
	"settings:acmeSecretKey": "acme-key",
	"settings:acmeWebhookSecret": "test-secret",
};

/**
 * What the provider does on its next refund call:
 * - "ok": creates the refund (or returns the one already created for that id);
 * - "refuse": refuses clearly, nothing created;
 * - "timeout": nothing known, nothing created;
 * - "lost": creates the refund, but the answer never arrives.
 */
type Next = "ok" | "refuse" | "timeout" | "lost";

/** Swap the harness's read-only catalogue for one that tracks stock. */
function trackStock(
	ctx: PluginContext,
	getCol: (name: string) => Map<string, unknown>,
	kvStore: Map<string, unknown>,
	start: number,
) {
	// Stock-tracked checkout lists cart locks by key prefix.
	(ctx.kv as unknown as { list: unknown }).list = async (prefix: string) =>
		Array.from(kvStore.entries())
			.filter(([key]) => key.startsWith(prefix))
			.map(([key, value]) => ({ key, value }));
	const data: Record<string, unknown> = {
		title: "Matchday ticket",
		type: "simple",
		prices: { KES: { amount: 150000 } },
		is_virtual: true,
		manage_stock: true,
		stock_quantity: start,
	};
	(ctx as unknown as { content: unknown }).content = {
		async get(collection: string, id: string) {
			return collection === "products" && id === "prod_ticket"
				? { id, status: "published", data }
				: null;
		},
		async update(_collection: string, _id: string, patch: Record<string, unknown>) {
			Object.assign(data, patch);
		},
	};
	return () => {
		const row = getCol("stock_levels").get("p:prod_ticket") as { onHand?: number } | undefined;
		return row?.onHand ?? (data.stock_quantity as number);
	};
}

async function paidOrder(opts: { stock?: number } = {}) {
	const created = new Map<string, number>();
	let calls = 0;
	const script: Next[] = [];
	const base = createMockPaymentProvider({ id: "acme" });
	const provider: PaymentProvider = {
		...base,
		async refund(ctx, input, credentials) {
			calls += 1;
			const next = script.shift() ?? "ok";
			if (next === "refuse") {
				throw new RefundRefusedError("The minimum refund is KES 5.00");
			}
			if (next === "timeout") throw new Error("network timeout");
			// Like Paystack's look-up or Stripe's Idempotency-Key: one refund per id.
			if (!created.has(input.refundRequestId)) {
				created.set(input.refundRequestId, input.amount ?? 0);
			}
			if (next === "lost") throw new Error("socket hang up");
			if (!base.refund) throw new Error("mock refund missing");
			return base.refund(ctx, input, credentials);
		},
	};
	registerPaymentProvider(provider);

	const { ctx, getCol, kvStore } = makeRouteContext(settings);
	const stock =
		opts.stock === undefined
			? () => undefined
			: trackStock(ctx, getCol as (name: string) => Map<string, unknown>, kvStore, opts.stock);
	const draftId = await startCheckout(ctx, `sess_${Math.random()}`);
	const paid = await deliverWebhook(
		ctx,
		JSON.stringify({
			id: `evt_${draftId}`,
			type: "charge.succeeded",
			orderDraftId: draftId,
			paymentReference: `pay_${draftId}`,
			amount: 150000,
			currency: "KES",
		}),
		{ "x-acme-signature": "signed" },
	);
	expect(paid.status).toBe(200);
	const order = Array.from(getCol("orders").values())[0] as unknown as Order;
	return {
		ctx,
		getCol,
		order,
		created,
		stock,
		calls: () => calls,
		next: (...steps: Next[]) => script.push(...steps),
	};
}

async function refund(ctx: PluginContext, orderId: string, input: Record<string, unknown>) {
	const routeCtx = {
		request: new Request(`http://test/admin/orders/refund?id=${orderId}`, { method: "POST" }),
		input: { currency: "KES", ...input },
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const res = (await adminApiRoutes["admin/orders/refund"].handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function discard(
	ctx: PluginContext,
	orderId: string,
	input: Record<string, unknown>,
	user = ADMIN_USER,
) {
	const routeCtx = {
		request: new Request(`http://test/admin/orders/refund-hold/discard?id=${orderId}`, {
			method: "POST",
		}),
		input,
		user,
	} as unknown as RouteContext;
	const handler = adminApiRoutes["admin/orders/refund-hold/discard"].handler;
	const res = (await handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function detail(ctx: PluginContext, orderId: string) {
	const routeCtx = {
		request: new Request(`http://test/admin/orders/item?id=${orderId}`),
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const res = (await adminApiRoutes["admin/orders/item"].handler(routeCtx, ctx)) as Response;
	return (await res.json()) as Record<string, unknown>;
}

describe("refund outcomes", () => {
	it("refuses a refund over the balance with 422, without a provider call or a hold", async () => {
		const { ctx, order, calls } = await paidOrder();
		const res = await refund(ctx, order.id, { amount: 150001, refundRequestId: "refund:over" });
		expect(res.status).toBe(422);
		expect(res.body.error).toMatchObject({
			code: "REFUND_REFUSED",
			message: expect.stringMatching(/exceeds remaining refundable/),
		});
		expect(calls()).toBe(0);
		expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();
	});

	it("passes a provider's clear refusal on as 422 and records nothing", async () => {
		const { ctx, order, getCol, next } = await paidOrder();
		next("refuse");
		const res = await refund(ctx, order.id, { amount: 100, refundRequestId: "refund:tiny" });
		expect(res.status).toBe(422);
		expect(res.body.error).toEqual({
			code: "REFUND_REFUSED",
			message: "The minimum refund is KES 5.00",
		});
		expect(getCol("refunds").size).toBe(0);
		expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();

		// Nothing is held: a new attempt with a new id goes straight through.
		const again = await refund(ctx, order.id, { amount: 500, refundRequestId: "refund:five" });
		expect(again.status).toBe(200);
	});

	it("answers 409 for an unclear failure and holds the order on the server", async () => {
		const { ctx, order, getCol, next } = await paidOrder();
		next("timeout");
		const res = await refund(ctx, order.id, {
			amount: 10_000,
			reason: "Damaged",
			refundRequestId: "refund:slow",
		});
		expect(res.status).toBe(409);
		expect(res.body.error).toMatchObject({
			code: "REFUND_UNCONFIRMED",
			refundRequestId: "refund:slow",
			amount: 10_000,
			currency: "KES",
		});
		expect(getCol("refunds").size).toBe(0);
		expect((await detail(ctx, order.id)).unconfirmedRefund).toMatchObject({
			refundRequestId: "refund:slow",
			amount: 10_000,
			currency: "KES",
			reason: "Damaged",
		});
	});

	it("refuses a different refund while one is unconfirmed, without calling the provider", async () => {
		const { ctx, order, calls, next } = await paidOrder();
		next("timeout");
		await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:slow" });
		expect(calls()).toBe(1);

		const other = await refund(ctx, order.id, { amount: 20_000, refundRequestId: "refund:new" });
		expect(other.status).toBe(409);
		expect(other.body.error).toMatchObject({
			code: "REFUND_UNCONFIRMED",
			refundRequestId: "refund:slow",
			amount: 10_000,
		});
		// The same id with another amount isn't the same refund either.
		const changed = await refund(ctx, order.id, { amount: 20_000, refundRequestId: "refund:slow" });
		expect(changed.status).toBe(409);
		expect(calls()).toBe(1);
	});

	it("records a lost refund once on retry and clears the hold", async () => {
		const { ctx, order, getCol, created, next } = await paidOrder();
		next("lost", "ok");
		const first = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:lost" });
		expect(first.status).toBe(409);
		expect(created.size).toBe(1);

		const retry = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:lost" });
		expect(retry.status).toBe(200);
		expect(retry.body.refund).toMatchObject({
			refundRequestId: "refund:lost",
			status: "succeeded",
		});
		expect(created.size).toBe(1);
		expect(getCol("refunds").size).toBe(1);
		expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();
	});

	it("clears the hold when the retry is refused, and answers 422", async () => {
		const { ctx, order, next } = await paidOrder();
		next("timeout", "refuse");
		await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:slow" });
		const retry = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:slow" });
		expect(retry.status).toBe(422);
		expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();
	});

	it("keeps the hold's first time and details across repeated unclear answers", async () => {
		const { ctx, order, next } = await paidOrder();
		next("timeout", "timeout");
		await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:slow" });
		const held = (await detail(ctx, order.id)).unconfirmedRefund;
		const retry = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:slow" });
		expect(retry.status).toBe(409);
		expect((await detail(ctx, order.id)).unconfirmedRefund).toEqual(held);
	});

	it("returns the real outcome when the hold can't be cleared", async () => {
		const { ctx, order, next } = await paidOrder();
		next("timeout", "ok");
		await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:slow" });
		const kvDelete = ctx.kv.delete;
		ctx.kv.delete = async () => {
			throw new Error("KV unavailable");
		};
		try {
			const retry = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:slow" });
			expect(retry.status).toBe(200);
			// The hold is still there; the next retry of the same id settles it.
			expect((await detail(ctx, order.id)).unconfirmedRefund).not.toBeNull();
		} finally {
			ctx.kv.delete = kvDelete;
		}
		const settled = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:slow" });
		expect(settled.status).toBe(200);
		expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();
	});

	describe("when a webhook records the lost refund first", () => {
		async function webhookRecords(
			ctx: PluginContext,
			getCol: (name: string) => Map<string, unknown>,
			refundRequestId: string,
			amount: number,
			tagged: boolean,
		) {
			const order = getCol("orders").values().next().value as Order;
			await recordRefundFromWebhook(ctx, order, {
				id: `mock_refund_${refundRequestId}`,
				amount,
				currency: "kes",
				status: "succeeded",
				...(tagged ? { metadata: { refundRequestId } } : {}),
			} as Parameters<typeof recordRefundFromWebhook>[2]);
		}

		it("records a partial refund once and releases the hold", async () => {
			const { ctx, order, getCol, next } = await paidOrder();
			next("lost", "ok");
			await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:lost" });
			await webhookRecords(ctx, getCol, "refund:lost", 10_000, true);

			const retry = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:lost" });
			expect(retry.status).toBe(200);
			expect(getCol("refunds").size).toBe(1);
			expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();
			const saved = getCol("orders").get(order.id) as Order;
			expect(saved.refundedTotal.amount).toBe(10_000);
		});

		it("answers recorded, not refused, for a full refund", async () => {
			const { ctx, order, getCol, next } = await paidOrder();
			next("lost", "ok");
			await refund(ctx, order.id, { amount: 150_000, refundRequestId: "refund:all" });
			await webhookRecords(ctx, getCol, "refund:all", 150_000, true);

			const retry = await refund(ctx, order.id, { amount: 150_000, refundRequestId: "refund:all" });
			expect(retry.status).toBe(200);
			expect(retry.body.refund).toMatchObject({ refundRequestId: "refund:all" });
			expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();
		});

		it("restocks once when the admin asked for Restock", async () => {
			const { ctx, order, getCol, next, stock } = await paidOrder({ stock: 10 });
			expect(stock()).toBe(9);
			next("lost", "ok", "ok");
			const ask = { amount: 150_000, refundRequestId: "refund:restock", restock: true };
			await refund(ctx, order.id, ask);
			await webhookRecords(ctx, getCol, "refund:restock", 150_000, true);
			expect(stock()).toBe(9);

			const retry = await refund(ctx, order.id, ask);
			expect(retry.status).toBe(200);
			expect(retry.body.refund).toMatchObject({ restocked: true });
			expect(stock()).toBe(10);

			// Pressed again: the same refund, and the stock goes back only once.
			expect((await refund(ctx, order.id, ask)).status).toBe(200);
			expect(stock()).toBe(10);
			expect(getCol("refunds").size).toBe(1);
		});

		it("leaves the stock alone when the admin didn't ask for Restock", async () => {
			const { ctx, order, getCol, next, stock } = await paidOrder({ stock: 10 });
			next("lost", "ok");
			const ask = { amount: 150_000, refundRequestId: "refund:keep" };
			await refund(ctx, order.id, ask);
			await webhookRecords(ctx, getCol, "refund:keep", 150_000, true);

			const retry = await refund(ctx, order.id, ask);
			expect(retry.status).toBe(200);
			expect(retry.body.refund).toMatchObject({ restocked: false });
			expect(stock()).toBe(9);
		});

		it("links an untagged webhook row instead of locking the order", async () => {
			// A refund made before refunds carried their request id.
			const { ctx, order, getCol, next } = await paidOrder();
			next("lost", "ok");
			await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:old" });
			await webhookRecords(ctx, getCol, "refund:old", 10_000, false);

			const retry = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:old" });
			expect(retry.status).toBe(200);
			expect(retry.body.refund).toMatchObject({ refundRequestId: "refund:old" });
			expect(getCol("refunds").size).toBe(1);
			const saved = getCol("orders").get(order.id) as Order;
			expect(saved.refundedTotal.amount).toBe(10_000);
			expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();
		});
	});

	it("keeps the held refund's lines and sends them again on a retry that leaves them out", async () => {
		const { ctx, order, getCol, next } = await paidOrder();
		const itemId = Array.from(getCol("order_items").keys())[0] as string;
		const lines = [{ orderItemId: itemId, quantity: 1, amount: 10_000, currency: "KES" }];
		next("timeout", "ok");
		const first = await refund(ctx, order.id, {
			amount: 10_000,
			refundRequestId: "refund:lines",
			lineItemRefunds: lines,
		});
		expect(first.status).toBe(409);
		expect((await detail(ctx, order.id)).unconfirmedRefund).toMatchObject({
			lineItemRefunds: lines,
		});

		const retry = await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:lines" });
		expect(retry.status).toBe(200);
		expect(retry.body.refund).toMatchObject({
			lineItemRefunds: [{ orderItemId: itemId, quantity: 1 }],
		});
	});

	describe("discarding a hold", () => {
		it("ends the hold, so a new refund can be issued", async () => {
			const { ctx, order, next, calls } = await paidOrder();
			next("timeout", "ok");
			await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:stuck" });

			const res = await discard(ctx, order.id, { refundRequestId: "refund:stuck" });
			expect(res.status).toBe(200);
			expect(res.body.unconfirmedRefund).toBeNull();
			expect((await detail(ctx, order.id)).unconfirmedRefund).toBeNull();
			expect(calls()).toBe(1);

			const fresh = await refund(ctx, order.id, { amount: 5_000, refundRequestId: "refund:new" });
			expect(fresh.status).toBe(200);
		});

		it("leaves a different held refund alone and names it", async () => {
			const { ctx, order, next } = await paidOrder();
			next("timeout");
			await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:held" });

			const res = await discard(ctx, order.id, { refundRequestId: "refund:other" });
			expect(res.status).toBe(409);
			expect(res.body.error).toMatchObject({
				code: "REFUND_UNCONFIRMED",
				refundRequestId: "refund:held",
			});
			expect((await detail(ctx, order.id)).unconfirmedRefund).toMatchObject({
				refundRequestId: "refund:held",
			});
		});

		it("answers with no hold when there is none, and needs a request id", async () => {
			const { ctx, order } = await paidOrder();
			const res = await discard(ctx, order.id, { refundRequestId: "refund:none" });
			expect(res.status).toBe(200);
			expect(res.body.unconfirmedRefund).toBeNull();
			expect((await discard(ctx, order.id, {})).status).toBe(400);
		});

		it("is for admins only", async () => {
			const { ctx, order, next } = await paidOrder();
			next("timeout");
			await refund(ctx, order.id, { amount: 10_000, refundRequestId: "refund:mine" });
			const res = await discard(ctx, order.id, { refundRequestId: "refund:mine" }, EDITOR_USER);
			expect(res.status).toBe(403);
			expect((await detail(ctx, order.id)).unconfirmedRefund).not.toBeNull();
		});
	});

	it("keeps 400 for bad input and 404 for an unknown order", async () => {
		const { ctx, order, calls } = await paidOrder();
		expect((await refund(ctx, order.id, { amount: "10" })).status).toBe(400);
		expect((await refund(ctx, order.id, { amount: 10.5 })).status).toBe(400);
		expect((await refund(ctx, order.id, { amount: 2 ** 53 })).status).toBe(400);
		expect((await refund(ctx, order.id, { amount: 0 })).status).toBe(400);
		expect(calls()).toBe(0);
		expect((await refund(ctx, "no_such_order", { amount: 100 })).status).toBe(404);
	});
});

describe("isRefundRefusedError", () => {
	it("recognises the error by code, from any copy of core", () => {
		expect(isRefundRefusedError(new RefundRefusedError("no"))).toBe(true);
		expect(isRefundRefusedError({ code: "refund_refused", message: "no" })).toBe(true);
		expect(isRefundRefusedError(new Error("refund_refused"))).toBe(false);
		expect(isRefundRefusedError(null)).toBe(false);
	});
});
