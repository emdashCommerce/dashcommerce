import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	type NormalizedPaymentEvent,
	type PaymentStatusResult,
	type ProviderSubscriptionInfo,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { RETURN_CHECK_INTERVAL_MS } from "../src/routes/orders-public";
import sandbox from "../src/sandbox-entry";
import type { CartState, Order } from "../src/types";
import { deliverWebhook, makeRouteContext, ticketCart } from "./helpers/route-harness";

/**
 * The thank-you poll (`orders/by-draft`) asks the provider about a hosted
 * draft and settles a verified payment, so a late or missing webhook no
 * longer leaves the shopper waiting. The webhook and the poll must never
 * both create an order.
 */

afterEach(() => resetPaymentProviders());

const DRAFT_ID = "0123456789abcdef0123456789abcdef";
const REFERENCE = `dc-${DRAFT_ID}`;
const TOTAL = 150_000;

type StatusFn = () => Promise<PaymentStatusResult>;

const paid: StatusFn = async () => ({
	status: "succeeded",
	checkoutReference: REFERENCE,
	paymentReference: REFERENCE,
	amount: TOTAL,
	currency: "KES",
});

function chargeEvent(
	subscription?: ProviderSubscriptionInfo,
	splitSettlement?: Extract<NormalizedPaymentEvent, { type: "charge.succeeded" }>["splitSettlement"],
): NormalizedPaymentEvent {
	return {
		type: "charge.succeeded",
		orderDraftId: DRAFT_ID,
		providerId: "flw",
		providerEventId: `charge.success:${REFERENCE}`,
		checkoutReference: REFERENCE,
		paymentReference: REFERENCE,
		amount: TOTAL,
		currency: "KES",
		customer: { email: "supporter@example.com" },
		...(subscription ? { subscription } : {}),
		...(splitSettlement ? { splitSettlement } : {}),
		raw: {},
	};
}

const SUBSCRIPTION: ProviderSubscriptionInfo = {
	providerSubscriptionId: "plan_return",
	status: "active",
	currentPeriodStart: "2026-01-01T00:00:00.000Z",
	currentPeriodEnd: "2026-02-01T00:00:00.000Z",
};

function subscriptionCart(sessionId: string): CartState {
	const cart = ticketCart(sessionId);
	cart.items = cart.items.map((item) => ({
		...item,
		subscriptionConfig: { interval: "month", intervalCount: 1 },
	}));
	return cart;
}

function setup(
	status: StatusFn,
	providerId = "flw",
	opts: {
		cart?: CartState;
		webhookSubscription?: ProviderSubscriptionInfo;
		webhookSplit?: Extract<NormalizedPaymentEvent, { type: "charge.succeeded" }>["splitSettlement"];
	} = {},
) {
	const calls = { status: 0 };
	resetPaymentProviders();
	const base = createMockPaymentProvider({ id: "flw" });
	registerPaymentProvider({
		...base,
		webhookHeaders: ["verif-hash"],
		parseWebhookEvent: () => chargeEvent(opts.webhookSubscription, opts.webhookSplit),
		async getPaymentStatus() {
			calls.status += 1;
			return status();
		},
	});
	const harness = makeRouteContext({
		"settings:paymentProvider": "flw",
		"settings:flwSecretKey": "test-key",
		"settings:flwWebhookSecret": "test-secret",
	});
	harness.ctx.kv.set(`draft:${DRAFT_ID}`, {
		cart: opts.cart ?? ticketCart("sess_return"),
		ttlMs: 900_000,
		createdAt: new Date().toISOString(),
		providerId,
		checkoutReference: REFERENCE,
	});
	return { ...harness, calls };
}

async function poll(ctx: PluginContext): Promise<{ status: string; order?: { total: unknown } }> {
	const request = new Request(`http://test/orders/by-draft?id=${DRAFT_ID}`);
	const routeCtx = { ...ctx, request } as unknown as RouteContext;
	const res = (await sandbox.routes["orders/by-draft"].handler(routeCtx, ctx)) as Response;
	expect(res.status).toBe(200);
	return (await res.json()) as { status: string; order?: { total: unknown } };
}

function webhook(ctx: PluginContext): Promise<Response> {
	return deliverWebhook(ctx, JSON.stringify({ event: "charge.success" }), {
		"verif-hash": "test-secret",
	});
}

function orders(getCol: (name: string) => Map<string, unknown>): Order[] {
	return Array.from(getCol("orders").values()) as Order[];
}

describe("hosted payment settled on return", () => {
	it("creates the order when the webhook never arrives", async () => {
		const { ctx, getCol, kvStore } = setup(paid);

		const body = await poll(ctx);

		expect(body.status).toBe("ready");
		expect(body.order?.total).toEqual({ amount: TOTAL, currency: "KES" });
		const created = orders(getCol);
		expect(created).toHaveLength(1);
		expect(created[0]?.customerEmail).toBe("supporter@example.com");
		expect(kvStore.has(`draft:${DRAFT_ID}`)).toBe(false);
		expect(kvStore.has(`return-check:${DRAFT_ID}`)).toBe(false);
	});

	it("answers a later webhook as a duplicate", async () => {
		const { ctx, getCol } = setup(paid);
		await poll(ctx);

		const res = await webhook(ctx);

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ duplicate: true });
		expect(orders(getCol)).toHaveLength(1);
	});

	it("records the provider's split from a webhook that arrives after the return check", async () => {
		const split = {
			allocations: [{ accountReference: "RS_V1", amountMinor: 90_000 }],
			platformRemainderMinor: 60_000,
			currency: "KES",
		};
		const { ctx, getCol } = setup(paid, "flw", { webhookSplit: split });
		await poll(ctx);
		expect(orders(getCol)[0]?.providerSplits).toBeUndefined();

		const res = await webhook(ctx);

		expect(await res.json()).toMatchObject({ duplicate: true });
		const [order] = orders(getCol);
		expect(orders(getCol)).toHaveLength(1);
		expect(order?.providerSplits?.allocations).toEqual([
			{ accountReference: "RS_V1", amount: { amount: 90_000, currency: "KES" } },
		]);
		expect(order?.providerSplits?.platformRemainder).toEqual({ amount: 60_000, currency: "KES" });

		// A repeat delivery leaves the recorded split as it is.
		await webhook(ctx);
		expect(orders(getCol)[0]?.providerSplits?.capturedAt).toBe(order?.providerSplits?.capturedAt);
	});

	it("creates one order when the webhook and the poll settle together", async () => {
		const { ctx, getCol } = setup(paid);

		const [res] = await Promise.all([webhook(ctx), poll(ctx)]);

		// Whichever lost is told to come back: the webhook gets 409 so the
		// provider retries, and the retry is a duplicate.
		expect([200, 409]).toContain(res.status);
		expect(orders(getCol)).toHaveLength(1);
		const retry = await webhook(ctx);
		expect(retry.status).toBe(200);
		expect(orders(getCol)).toHaveLength(1);
	});

	it.each([
		["amount", async () => ({ ...(await paid()), amount: TOTAL - 1 })],
		["currency", async () => ({ ...(await paid()), currency: "USD" })],
		["reference", async () => ({ ...(await paid()), checkoutReference: "dc-other" })],
		["unpaid", async (): Promise<PaymentStatusResult> => ({ status: "pending" })],
	] as Array<[string, StatusFn]>)("creates no order on a %s mismatch", async (name, status) => {
		const { ctx, getCol, kvStore, logs } = setup(status);

		const body = await poll(ctx);

		expect(body.status).toBe("pending");
		expect(orders(getCol)).toHaveLength(0);
		expect(kvStore.has(`draft:${DRAFT_ID}`)).toBe(true);
		if (name !== "unpaid") {
			const reason = (meta: unknown) => (meta as { reason?: string } | undefined)?.reason;
			expect(logs.some((l) => l.level === "warn" && reason(l.meta) === name)).toBe(true);
		}
	});

	it("logs a payment the provider reports failed, and creates no order", async () => {
		const { ctx, getCol, logs } = setup(async () => ({ status: "failed", reason: "declined" }));

		expect((await poll(ctx)).status).toBe("pending");
		expect(orders(getCol)).toHaveLength(0);
		expect(logs.some((l) => /reports the hosted payment failed/.test(l.msg))).toBe(true);
	});

	it("returns pending when the provider API fails", async () => {
		const { ctx, getCol, logs } = setup(async () => {
			throw new Error("provider down");
		});

		const body = await poll(ctx);

		expect(body.status).toBe("pending");
		expect(orders(getCol)).toHaveLength(0);
		expect(logs.some((l) => l.level === "warn" && /on return/.test(l.msg))).toBe(true);
	});

	it("asks the provider at most once per interval", async () => {
		const { ctx, calls, kvStore } = setup(async () => ({ status: "pending" }));

		await poll(ctx);
		await poll(ctx);
		await poll(ctx);
		expect(calls.status).toBe(1);

		kvStore.set(`return-check:${DRAFT_ID}`, Date.now() - RETURN_CHECK_INTERVAL_MS - 1);
		await poll(ctx);
		expect(calls.status).toBe(2);
	});

	it("leaves Stripe drafts to the webhook", async () => {
		const { ctx, calls, getCol } = setup(paid, "stripe");

		const body = await poll(ctx);

		expect(body.status).toBe("pending");
		expect(calls.status).toBe(0);
		expect(orders(getCol)).toHaveLength(0);
	});

	it("lets the webhook settle after a failed return attempt", async () => {
		const { ctx, getCol } = setup(paid);
		const store = getCol("orders");
		const realSet = store.set.bind(store);
		let failOnce = true;
		store.set = (key: string, value: unknown) => {
			if (failOnce) {
				failOnce = false;
				throw new Error("storage hiccup");
			}
			return realSet(key, value);
		};

		expect((await poll(ctx)).status).toBe("pending");
		const res = await webhook(ctx);

		expect(res.status).toBe(200);
		expect(orders(getCol)).toHaveLength(1);
	});

	it("links a subscription's first payment settled on return", async () => {
		const withSubscription: StatusFn = async () => ({
			...(await paid()),
			subscription: SUBSCRIPTION,
		});
		const { ctx, getCol } = setup(withSubscription, "flw", {
			cart: subscriptionCart("sess_sub_return"),
		});
		const sent: Array<{ subject: string }> = [];
		(ctx as unknown as { email: unknown }).email = {
			async send(m: { subject: string }) {
				sent.push(m);
			},
		};

		expect((await poll(ctx)).status).toBe("ready");
		await poll(ctx);

		expect(orders(getCol)[0]?.subscriptionIds?.length).toBe(1);
		expect(getCol("subscriptions").size).toBe(1);
		// The started email goes out once, from the return check as from a webhook.
		expect(sent.filter((m) => m.subject.endsWith("subscription at Shop"))).toHaveLength(1);
	});

	it("lets the webhook link a subscription the provider's status left out", async () => {
		const { ctx, getCol } = setup(paid, "flw", {
			cart: subscriptionCart("sess_sub_late"),
			webhookSubscription: SUBSCRIPTION,
		});
		// The order is recorded, but linking needs the plan, so this poll waits.
		await poll(ctx);
		expect(orders(getCol)).toHaveLength(1);
		expect((await poll(ctx)).status).toBe("ready");

		const res = await webhook(ctx);

		expect(res.status).toBe(200);
		expect(orders(getCol)).toHaveLength(1);
		expect(orders(getCol)[0]?.subscriptionIds?.length).toBe(1);
		expect(getCol("subscriptions").size).toBe(1);
	});

	it("waits while another caller is creating the order", async () => {
		const { ctx, getCol } = setup(paid);
		getCol("stripe_events").set("claim_held", {
			id: "claim_held",
			stripeEventId: `order-create:${REFERENCE}`,
			type: "order-create",
			createdAt: new Date().toISOString(),
		});

		expect((await poll(ctx)).status).toBe("pending");
		expect(orders(getCol)).toHaveLength(0);
	});

	it("takes over a claim left by a caller that died", async () => {
		const { ctx, getCol } = setup(paid);
		getCol("stripe_events").set("claim_stale", {
			id: "claim_stale",
			stripeEventId: `order-create:${REFERENCE}`,
			type: "order-create",
			createdAt: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
		});

		expect((await poll(ctx)).status).toBe("ready");
		expect(orders(getCol)).toHaveLength(1);
	});

	it("asks the provider to retry a webhook while the return check holds the claim", async () => {
		const { ctx, getCol } = setup(paid);
		getCol("stripe_events").set("claim_held", {
			id: "claim_held",
			stripeEventId: `order-create:${REFERENCE}`,
			type: "order-create",
			createdAt: new Date().toISOString(),
		});

		const res = await webhook(ctx);
		expect(res.status).toBe(409);
		expect(orders(getCol)).toHaveLength(0);

		// The holder failed and released its claim without writing the order:
		// the provider's retry creates it.
		getCol("stripe_events").delete("claim_held");
		const retry = await webhook(ctx);
		expect(retry.status).toBe(200);
		expect(orders(getCol)).toHaveLength(1);
	});
});
