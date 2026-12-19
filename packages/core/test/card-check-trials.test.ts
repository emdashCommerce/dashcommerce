/**
 * Free trials started with a card check (`capabilities.subscriptionTrials:
 * "card_check"`): the check makes a 0 order, the provider starts the
 * subscription with a start date, core refunds the check, and every step
 * survives retries and failures.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { cronHandler } from "../src/hooks/cron";
import {
	type NormalizedPaymentEvent,
	type PaymentProvider,
	type ProviderSubscriptionInfo,
	type RefundResult,
	type StartTrialSubscriptionInput,
	TrialNotPossibleError,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { CardCheckRecord } from "../src/subscriptions/card-check";
import { cancel } from "../src/subscriptions/lifecycle";
import type { CartState, Order, Subscription } from "../src/types";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const DRAFT_ID = "0123456789abcdef0123456789abcdef";
const CHECK = 1000;
const SETTINGS = {
	"settings:paymentProvider": "acme",
	"settings:acmeSecretKey": "acme-key",
	"settings:acmeWebhookSecret": "test-secret",
};
const DAY = 86_400_000;

interface AcmeOptions {
	/** Charged amount the provider reports. */
	charged?: number;
	/** Errors startTrialSubscription throws, in order, before it works. */
	startErrors?: Error[];
	/** Errors refund throws, in order, before it works. */
	refundErrors?: Error[];
	refundStatus?: RefundResult["status"];
}

/**
 * A card-check provider. The webhook body is `{ charge: true }` for the
 * card check, `{ refund: {...} }` for a refund update, or a subscription
 * event's fields.
 */
function acme(options: AcmeOptions = {}) {
	const starts: StartTrialSubscriptionInput[] = [];
	const refunds: Array<{ refundRequestId: string; amount?: number; paymentReference: string }> = [];
	const startErrors = [...(options.startErrors ?? [])];
	const refundErrors = [...(options.refundErrors ?? [])];
	let created = 0;
	const provider: PaymentProvider = {
		...createMockPaymentProvider({ id: "acme" }),
		label: "Acme Pay",
		webhookHeaders: ["x-acme-signature"],
		capabilities: { subscriptions: true, subscriptionTrials: "card_check" },
		parseWebhookEvent(raw): NormalizedPaymentEvent {
			const body = JSON.parse(raw) as Record<string, unknown>;
			if (body.charge) {
				return {
					type: "charge.succeeded",
					orderDraftId: DRAFT_ID,
					providerId: "acme",
					providerEventId: String(body.eventId ?? "evt_check"),
					paymentReference: "ref_check",
					amount: options.charged ?? CHECK,
					currency: "KES",
					customer: { email: "supporter@example.com" },
					raw: body,
				};
			}
			if (body.refund) {
				const r = body.refund as { id: string; status: "pending" | "succeeded" | "failed" };
				return {
					type: "refund.updated",
					providerId: "acme",
					providerEventId: `refund:${r.id}:${r.status}`,
					providerRefundId: r.id,
					status: r.status,
					raw: body,
				};
			}
			return {
				type: "subscription.updated",
				providerId: "acme",
				providerEventId: String(body.providerEventId ?? "evt_sub"),
				status: "active",
				raw: body,
				...(body as object),
			} as NormalizedPaymentEvent;
		},
		async startTrialSubscription(_ctx, input): Promise<ProviderSubscriptionInfo> {
			starts.push(input);
			const err = startErrors.shift();
			if (err) throw err;
			created = Math.max(created, 1);
			return {
				providerSubscriptionId: "PLN_trial",
				status: "active",
				amount: 150_000,
				currency: "KES",
				providerSubscriptionRef: "SUB_trial",
				providerSubscriptionToken: "tok_trial",
			};
		},
		async refund(_ctx, input): Promise<RefundResult> {
			refunds.push({
				refundRequestId: input.refundRequestId,
				amount: input.amount,
				paymentReference: input.paymentReference,
			});
			const err = refundErrors.shift();
			if (err) throw err;
			return {
				providerRefundId: `rf_${input.refundRequestId}`,
				refundRequestId: input.refundRequestId,
				status: options.refundStatus ?? "pending",
				amount: input.amount ?? 0,
				currency: input.currency,
			};
		},
	};
	registerPaymentProvider(provider);
	return { provider, starts, refunds, subscriptionsCreated: () => created };
}

function trialCart(sessionId: string, trialDays = 14): CartState {
	const cart = ticketCart(sessionId);
	cart.items = cart.items.map((item) => ({
		...item,
		subscriptionConfig: { interval: "month", intervalCount: 1, trialDays },
	}));
	return cart;
}

async function withDraft(ctx: PluginContext, trialDays = 14): Promise<void> {
	await ctx.kv.set(`draft:${DRAFT_ID}`, {
		cart: trialCart("sess_trial", trialDays),
		ttlMs: 900_000,
		createdAt: new Date().toISOString(),
		providerId: "acme",
		checkoutReference: "ref_check",
		cardCheck: { amount: CHECK },
	});
}

async function deliver(ctx: PluginContext, body: unknown): Promise<Response> {
	const request = new Request("http://test/checkout/webhook", {
		method: "POST",
		headers: { "x-acme-signature": "signed" },
		body: JSON.stringify(body),
	});
	const routeCtx = { ...ctx, request } as unknown as RouteContext;
	try {
		return (await sandbox.routes["checkout/webhook"].handler(routeCtx, ctx)) as Response;
	} catch (err) {
		return new Response(JSON.stringify({ error: String(err) }), { status: 500 });
	}
}

function onlyOrder(getCol: (name: string) => Map<string, unknown>): Order {
	const orders = [...getCol("orders").entries()];
	expect(orders).toHaveLength(1);
	const [id, order] = orders[0] as [string, Order];
	return { ...order, id };
}

function checkOf(order: Order): CardCheckRecord {
	return order.metadata?.cardCheck as CardCheckRecord;
}

/** Make the order's next sweep try due now (and, optionally, its trial older). */
function age(getCol: (name: string) => Map<string, unknown>, orderId: string, paidAgoMs = 0): void {
	const order = getCol("orders").get(orderId) as Order;
	const check = checkOf(order);
	getCol("orders").set(orderId, {
		...order,
		metadata: {
			...order.metadata,
			cardCheck: {
				...check,
				nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
				paidAt: new Date(Date.now() - paidAgoMs).toISOString(),
			},
		},
	});
}

async function sweep(ctx: PluginContext): Promise<void> {
	await cronHandler({ name: "sweep-stock-locks", scheduledAt: new Date().toISOString() }, ctx);
}

describe("card-check free trials", () => {
	it("makes a 0 order, starts the subscription as trialing and refunds the check once", async () => {
		const acmePay = acme();
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);

		const before = Date.now();
		const res = await deliver(ctx, { charge: true });
		expect(res.status).toBe(200);

		const order = onlyOrder(getCol);
		expect(order.total.amount).toBe(0);
		expect(order.refundedTotal.amount).toBe(0);
		expect(order.status).toBe("processing");
		expect(order.paymentReference).toBe("ref_check");

		const check = checkOf(order);
		expect(check).toMatchObject({
			reference: "ref_check",
			amount: CHECK,
			currency: "KES",
			subscription: "started",
			refund: "requested",
			providerRefundId: `rf_cardcheck-${order.id}`,
		});
		const trialEnd = Date.parse(check.trialEndsAt);
		expect(trialEnd).toBeGreaterThanOrEqual(before + 14 * DAY);
		expect(trialEnd).toBeLessThanOrEqual(Date.now() + 14 * DAY);

		expect(acmePay.starts).toEqual([
			{
				paymentReference: "ref_check",
				trialEndsAt: check.trialEndsAt,
				customerEmail: "supporter@example.com",
				currency: "KES",
			},
		]);
		expect(acmePay.refunds).toEqual([
			{ refundRequestId: `cardcheck-${order.id}`, amount: CHECK, paymentReference: "ref_check" },
		]);

		const subs = [...getCol("subscriptions").values()] as Subscription[];
		expect(subs).toHaveLength(1);
		expect(subs[0]).toMatchObject({
			providerSubscriptionId: "PLN_trial",
			providerSubscriptionRef: "SUB_trial",
			providerSubscriptionToken: "tok_trial",
			status: "trialing",
			trialEndsAt: check.trialEndsAt,
			currentPeriodEnd: check.trialEndsAt,
			renewalAmount: { amount: 150_000, currency: "KES" },
		});
		expect(order.subscriptionIds).toHaveLength(1);
		// No refund row: the check was never a payment for the order.
		expect(getCol("refunds").size).toBe(0);
		expect(await ctx.kv.list("card-check:pending:")).toEqual([]);
	});

	it("sends one started email that gives the trial's end date", async () => {
		acme();
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		const sent: Array<{ subject: string; text: string }> = [];
		(ctx as unknown as { email: unknown }).email = {
			async send(m: { subject: string; text: string }) {
				sent.push(m);
			},
		};
		await withDraft(ctx);

		await deliver(ctx, { charge: true });
		await deliver(ctx, { charge: true, eventId: "evt_check_again" });

		const started = sent.filter((m) => m.subject.endsWith("subscription at Shop"));
		expect(started).toHaveLength(1);
		const check = checkOf(onlyOrder(getCol));
		const trialEnd = new Date(check.trialEndsAt).toLocaleDateString("en-US", {
			year: "numeric",
			month: "long",
			day: "numeric",
		});
		expect(started[0]?.text).toContain(`Your free trial runs until ${trialEnd}.`);
		expect(started[0]?.text).toContain("https://shop.example/subscriptions/acme:PLN_trial.");
	});

	it("does nothing more when the charge is delivered again", async () => {
		const acmePay = acme();
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);

		await deliver(ctx, { charge: true });
		const again = await deliver(ctx, { charge: true, eventId: "evt_check_again" });
		expect(again.status).toBe(200);
		expect(await again.json()).toMatchObject({ duplicate: true });
		expect(getCol("orders").size).toBe(1);
		expect(getCol("subscriptions").size).toBe(1);
		expect(acmePay.starts).toHaveLength(1);
		expect(acmePay.refunds).toHaveLength(1);
	});

	it("creates no order when the charge isn't the card check's amount", async () => {
		const acmePay = acme({ charged: 150_000 });
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);

		const res = await deliver(ctx, { charge: true });
		expect(res.status).toBe(500);
		expect(getCol("orders").size).toBe(0);
		expect(acmePay.starts).toHaveLength(0);
		expect(acmePay.refunds).toHaveLength(0);
	});

	it("refunds the check and cancels the order when the card can't be billed later", async () => {
		const acmePay = acme({
			startErrors: [new TrialNotPossibleError("Paystack can't charge this card again")],
		});
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);

		const res = await deliver(ctx, { charge: true });
		expect(res.status).toBe(200);
		const order = onlyOrder(getCol);
		expect(order.status).toBe("cancelled");
		expect(checkOf(order)).toMatchObject({
			subscription: "not_possible",
			refund: "requested",
			shopperMessage: "This card can't be saved for renewals. Please try another card.",
		});
		expect(getCol("subscriptions").size).toBe(0);
		expect(acmePay.refunds).toHaveLength(1);
		expect(await ctx.kv.list("card-check:pending:")).toEqual([]);
	});

	it("asks the provider to redeliver when the subscription can't start yet, and starts it once on the retry", async () => {
		const acmePay = acme({ startErrors: [new Error("Paystack is down")] });
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);

		const first = await deliver(ctx, { charge: true });
		expect(first.status).toBe(500);
		let order = onlyOrder(getCol);
		expect(checkOf(order)).toMatchObject({
			subscription: "pending",
			refund: "pending",
			attempts: 1,
			lastError: "Paystack is down",
		});
		// The check isn't refunded while the trial can still start.
		expect(acmePay.refunds).toHaveLength(0);
		expect(await ctx.kv.list("card-check:pending:")).toHaveLength(1);

		const retry = await deliver(ctx, { charge: true });
		expect(retry.status).toBe(200);
		order = onlyOrder(getCol);
		expect(checkOf(order)).toMatchObject({ subscription: "started", refund: "requested" });
		expect(getCol("subscriptions").size).toBe(1);
		expect(acmePay.refunds).toHaveLength(1);
	});

	it("keeps retrying from the cron sweep, then refunds the check and stops after three days", async () => {
		const down = () => new Error("Paystack is down");
		const acmePay = acme({ startErrors: [down(), down(), down()] });
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);

		await deliver(ctx, { charge: true });
		const { id } = onlyOrder(getCol);

		// Not due yet: the sweep leaves it.
		await sweep(ctx);
		expect(acmePay.starts).toHaveLength(1);

		age(getCol, id);
		await sweep(ctx);
		expect(acmePay.starts).toHaveLength(2);
		expect(checkOf(onlyOrder(getCol)).subscription).toBe("pending");

		age(getCol, id, 3 * DAY + 60_000);
		await sweep(ctx);
		const order = onlyOrder(getCol);
		expect(checkOf(order)).toMatchObject({ subscription: "failed", refund: "requested" });
		expect(acmePay.refunds).toHaveLength(1);
		expect(getCol("subscriptions").size).toBe(0);
		expect(await ctx.kv.list("card-check:pending:")).toEqual([]);
	});

	it("keeps the subscription when the refund fails, and the sweep retries it with the same id", async () => {
		const acmePay = acme({ refundErrors: [new Error("Insufficient pending payout")] });
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);

		const res = await deliver(ctx, { charge: true });
		expect(res.status).toBe(200);
		let order = onlyOrder(getCol);
		expect(checkOf(order)).toMatchObject({
			subscription: "started",
			refund: "pending",
			lastError: "Insufficient pending payout",
		});
		expect(getCol("subscriptions").size).toBe(1);

		age(getCol, order.id);
		await sweep(ctx);
		order = onlyOrder(getCol);
		expect(checkOf(order).refund).toBe("requested");
		expect(acmePay.refunds.map((r) => r.refundRequestId)).toEqual([
			`cardcheck-${order.id}`,
			`cardcheck-${order.id}`,
		]);
		expect(acmePay.starts).toHaveLength(1);
	});

	it("marks the refund failed when it still fails after three days", async () => {
		const refuse = () => new Error("Insufficient pending payout");
		acme({ refundErrors: [refuse(), refuse()] });
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);
		await deliver(ctx, { charge: true });
		const { id } = onlyOrder(getCol);

		age(getCol, id, 3 * DAY + 60_000);
		await sweep(ctx);
		expect(checkOf(onlyOrder(getCol)).refund).toBe("failed");
		expect(await ctx.kv.list("card-check:pending:")).toEqual([]);
	});

	it("records the provider's refund updates on the card check, not as an order refund", async () => {
		acme();
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);
		await deliver(ctx, { charge: true });
		const { id } = onlyOrder(getCol);

		const done = await deliver(ctx, { refund: { id: `rf_cardcheck-${id}`, status: "succeeded" } });
		expect(await done.json()).toEqual({ received: true, cardCheck: true });
		let order = onlyOrder(getCol);
		expect(checkOf(order).refund).toBe("succeeded");
		expect(order.refundedTotal.amount).toBe(0);
		expect(order.paymentStatus).toBe("paid");

		await deliver(ctx, { refund: { id: `rf_cardcheck-${id}`, status: "failed" } });
		order = onlyOrder(getCol);
		expect(checkOf(order).refund).toBe("failed");
		expect(getCol("refunds").size).toBe(0);
	});

	it("stays trialing when the provider reports the new subscription as active", async () => {
		acme();
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);
		// The provider's "subscription created" lands before the card check.
		await deliver(ctx, {
			providerEventId: "evt_create_early",
			providerSubscriptionId: "PLN_trial",
			providerSubscriptionRef: "SUB_trial",
		});
		await deliver(ctx, { charge: true });
		await deliver(ctx, {
			providerEventId: "evt_create_late",
			providerSubscriptionId: "PLN_trial",
			providerSubscriptionRef: "SUB_trial",
		});
		const sub = [...getCol("subscriptions").values()][0] as Subscription;
		expect(sub.status).toBe("trialing");
	});

	it("moves to active on the first paid charge after the trial", async () => {
		const provider = acme();
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);
		await deliver(ctx, { charge: true });
		const [subId, sub] = [...getCol("subscriptions").entries()][0] as [string, Subscription];

		// The provider's first plan charge: its own reference, no draft.
		provider.provider.parseWebhookEvent = () => ({
			type: "charge.succeeded",
			orderDraftId: "",
			providerId: "acme",
			providerEventId: "evt_first_renewal",
			paymentReference: "ref_first_renewal",
			amount: 150_000,
			currency: "KES",
			customer: { email: "supporter@example.com" },
			subscription: { providerSubscriptionId: "PLN_trial", status: "active" },
			raw: {},
		});
		const res = await deliver(ctx, { renewal: true });
		expect(await res.json()).toMatchObject({ renewal: true });
		const after = getCol("subscriptions").get(subId) as Subscription;
		expect(after.status).toBe("active");
		expect(after.currentPeriodStart).toBe(sub.trialEndsAt as string);
		expect(getCol("orders").size).toBe(1);
	});

	it("stays trialing after an admin cancel during the trial", async () => {
		const acmePay = acme();
		acmePay.provider.cancelSubscription = async (_ctx, input) => ({
			providerSubscriptionId: input.providerSubscriptionId,
			status: "active",
			cancelAtPeriodEnd: true,
		});
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await withDraft(ctx);
		await deliver(ctx, { charge: true });
		const [subId] = [...getCol("subscriptions").keys()] as string[];

		await cancel(ctx, { subscriptionId: subId as string, mode: "at_period_end" });
		const after = getCol("subscriptions").get(subId as string) as Subscription;
		expect(after.status).toBe("trialing");
		expect(after.cancelAtPeriodEnd).toBe(true);
	});
});

describe("checking out a card-check trial", () => {
	it("charges the card check, not the free-order path, though nothing is billed today", async () => {
		const { provider } = acme();
		const sent: unknown[] = [];
		registerPaymentProvider(
			{
				...provider,
				async initCheckout(c, input, creds) {
					sent.push(input);
					return {
						...(await provider.initCheckout(c, input, creds)),
						cardCheck: { amount: CHECK },
					};
				},
			},
			{ override: true },
		);
		const { ctx, getCol, products } = makeRouteContext(SETTINGS);
		const ticket = products.get("prod_ticket");
		if (!ticket) throw new Error("prod_ticket missing from the harness");
		ticket.data = {
			...ticket.data,
			subscription_config: { interval: "month", interval_count: 1, trial_days: 14 },
		};
		await ctx.kv.set("cart:sess_trial_checkout", trialCart("sess_trial_checkout"));

		const routeCtx = {
			...ctx,
			request: new Request("http://test/checkout/create-session", {
				method: "POST",
				headers: { Cookie: "dashcommerce_sid=sess_trial_checkout" },
			}),
			input: {},
		} as unknown as RouteContext;
		const res = (await sandbox.routes["checkout/create-session"].handler(routeCtx, ctx)) as Response;
		const body = (await res.json()) as Record<string, unknown>;

		expect(res.status).toBe(200);
		// The provider was asked for the card check, and no order exists yet:
		// a free order would have been created on the spot with provider "free".
		expect(sent).toHaveLength(1);
		expect(getCol("orders").size).toBe(0);
		const draft = (await ctx.kv.get(`draft:${body.orderDraftId}`)) as Record<string, unknown>;
		expect(draft.providerId).toBe("acme");
		expect(draft.cardCheck).toEqual({ amount: CHECK });
	});
});
