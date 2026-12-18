/**
 * Every subscription email carries a signed link to the subscription's own
 * page, whatever the provider: renewals on Stripe and on providers, and the
 * payment-failed email. A replayed webhook sends no second renewal email.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	composeSubscriptionStarted,
	sendSubscriptionStartedOnce,
} from "../src/emails/subscription-started";
import {
	type NormalizedPaymentEvent,
	type PaymentProvider,
	type ProviderSubscriptionInfo,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import { linkFirstPeriodOrder } from "../src/subscriptions/create";
import { handleInvoicePaymentFailed } from "../src/subscriptions/dunning";
import { verifyToken } from "../src/subscriptions/tokens";
import type { CartState, Order, Subscription } from "../src/types";
import { deliverWebhook, makeRouteContext, ticketCart } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

interface SentEmail {
	to: string;
	subject: string;
	text: string;
	html: string;
}

function captureEmails(ctx: PluginContext): SentEmail[] {
	const sent: SentEmail[] = [];
	(ctx as unknown as { email: unknown }).email = {
		async send(m: SentEmail) {
			sent.push(m);
		},
	};
	return sent;
}

/** The signed link in an email's text part, checked against its signature. */
async function manageLinkIn(ctx: PluginContext, email: SentEmail | undefined) {
	const match = email?.text.match(/https:\/\/shop\.example\/subscriptions\/(\S+)/);
	expect(match).not.toBeNull();
	return verifyToken(ctx, decodeURIComponent(match?.[1] ?? ""));
}

const baseSub = {
	productId: "prod_ticket",
	status: "active",
	currency: "KES",
	unitAmount: { currency: "KES", amount: 300_000 },
	quantity: 1,
	interval: "month",
	intervalCount: 1,
	currentPeriodStart: "2026-01-01T00:00:00.000Z",
	currentPeriodEnd: "2026-02-01T00:00:00.000Z",
	cancelAtPeriodEnd: false,
	customerId: "cust_1",
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
};

const customer = {
	email: "subscriber@example.com",
	firstName: "Wanjiru",
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
};

// ── Stripe ────────────────────────────────────────────────────────────────

const whsec = "whsec_test_subscription_links";

async function stripeSignature(payload: string): Promise<string> {
	const t = Math.floor(Date.now() / 1000);
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(whsec),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
	return `t=${t},v1=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function sendStripeEvent(ctx: PluginContext, event: unknown): Promise<Response> {
	const payload = JSON.stringify(event);
	return deliverWebhook(ctx, payload, { "stripe-signature": await stripeSignature(payload) });
}

function stripeShop() {
	const h = makeRouteContext({
		"settings:paymentProvider": "stripe",
		"settings:stripeSecretKey": "sk_test_links",
		"settings:stripeWebhookSecret": whsec,
	});
	h.getCol("subscriptions").set("s1", { ...baseSub, stripeSubscriptionId: "sub_123" });
	h.getCol("customers").set("cust_1", customer);
	return h;
}

const cycleInvoice = (eventId: string) => ({
	id: eventId,
	type: "invoice.payment_succeeded",
	data: {
		object: {
			id: "in_cycle_1",
			subscription: "sub_123",
			status: "paid",
			billing_reason: "subscription_cycle",
			payment_intent: "pi_cycle_1",
			amount_paid: 300_000,
			amount_due: 300_000,
			currency: "kes",
			attempt_count: 1,
		},
	},
});

describe("the Stripe renewal email", () => {
	it("links to the subscription's own page, once per invoice", async () => {
		const { ctx } = stripeShop();
		const sent = captureEmails(ctx);
		expect((await sendStripeEvent(ctx, cycleInvoice("evt_1"))).status).toBe(200);
		expect((await sendStripeEvent(ctx, cycleInvoice("evt_1_again"))).status).toBe(200);

		const renewals = sent.filter((m) => m.subject.startsWith("Subscription renewed"));
		expect(renewals).toHaveLength(1);
		expect(renewals[0]?.text).not.toContain("https://shop.example/account");
		expect(await manageLinkIn(ctx, renewals[0])).toEqual({ ok: true, subscriptionId: "sub_123" });
	});
});

const stripeSubscription = (eventId: string, type: string, customer: string) => ({
	id: eventId,
	type,
	data: {
		object: {
			id: "sub_new",
			customer,
			status: "active",
			cancel_at_period_end: false,
			current_period_start: 1_767_225_600,
			current_period_end: 1_769_904_000,
			items: {
				data: [
					{
						quantity: 1,
						current_period_start: 1_767_225_600,
						current_period_end: 1_769_904_000,
						price: {
							currency: "kes",
							unit_amount: 300_000,
							recurring: { interval: "month", interval_count: 1 },
						},
					},
				],
			},
			metadata: { dashcommerceProductId: "prod_ticket" },
		},
	},
});

const isStarted = (m: SentEmail) => m.subject.endsWith("subscription at Shop");

describe("the subscription started email", () => {
	it("goes out once when a Stripe subscription is created for a known customer", async () => {
		const { ctx, getCol } = stripeShop();
		getCol("customers").set("cust_1", { ...customer, stripeCustomerId: "cus_known" });
		const sent = captureEmails(ctx);
		const created = stripeSubscription("evt_c", "customer.subscription.created", "cus_known");
		expect((await sendStripeEvent(ctx, created)).status).toBe(200);
		const updated = stripeSubscription("evt_u", "customer.subscription.updated", "cus_known");
		expect((await sendStripeEvent(ctx, updated)).status).toBe(200);

		const started = sent.filter(isStarted);
		expect(started).toHaveLength(1);
		expect(started[0]?.to).toBe("subscriber@example.com");
		expect(started[0]?.subject).toBe("Your Matchday ticket subscription at Shop");
		expect(started[0]?.text).toContain("Thanks for subscribing to Matchday ticket: KES");
		expect(started[0]?.text).toContain("Next payment: February 1, 2026.");
		expect(await manageLinkIn(ctx, started[0])).toEqual({ ok: true, subscriptionId: "sub_new" });
	});

	it("waits for the customer when the Stripe event beats checkout", async () => {
		const { ctx, getCol } = stripeShop();
		const sent = captureEmails(ctx);
		const created = stripeSubscription("evt_c", "customer.subscription.created", "cus_unknown");
		await sendStripeEvent(ctx, created);
		expect(sent.filter(isStarted)).toHaveLength(0);

		const [id, row] = [...getCol("subscriptions").entries()].find(
			([, r]) => (r as Subscription).stripeSubscriptionId === "sub_new",
		) as [string, Subscription];
		await linkFirstPeriodOrder(ctx, { id: "o1", customerId: "cust_1" } as unknown as Order, {
			...row,
			id,
		});
		expect(sent.filter(isStarted)).toHaveLength(1);
	});

	it("goes out when a Stripe subscription created incomplete becomes active", async () => {
		const { ctx, getCol } = stripeShop();
		getCol("customers").set("cust_1", { ...customer, stripeCustomerId: "cus_known" });
		const sent = captureEmails(ctx);
		const created = stripeSubscription("evt_c", "customer.subscription.created", "cus_known");
		created.data.object.status = "incomplete";
		await sendStripeEvent(ctx, created);
		expect(sent.filter(isStarted)).toHaveLength(0);

		await sendStripeEvent(
			ctx,
			stripeSubscription("evt_u", "customer.subscription.updated", "cus_known"),
		);
		expect(sent.filter(isStarted)).toHaveLength(1);
	});

	it("is not sent when a past-due subscription recovers", async () => {
		const { ctx, getCol } = stripeShop();
		getCol("customers").set("cust_1", { ...customer, stripeCustomerId: "cus_known" });
		getCol("subscriptions").set("s_due", {
			...baseSub,
			status: "past_due",
			stripeSubscriptionId: "sub_new",
		});
		const sent = captureEmails(ctx);
		await sendStripeEvent(
			ctx,
			stripeSubscription("evt_u", "customer.subscription.updated", "cus_known"),
		);
		expect(sent.filter(isStarted)).toHaveLength(0);
	});

	it("sends once when a second webhook arrives while the first is sending", async () => {
		const { ctx } = stripeShop();
		const sent: SentEmail[] = [];
		let release = () => {};
		const slow = new Promise<void>((r) => {
			release = r;
		});
		(ctx as unknown as { email: unknown }).email = {
			async send(m: SentEmail) {
				sent.push(m);
				await slow;
			},
		};
		const sub = {
			...baseSub,
			id: "s1",
			stripeSubscriptionId: "sub_123",
		} as unknown as Subscription;
		const first = sendSubscriptionStartedOnce(ctx, sub);
		while (sent.length === 0) await new Promise((r) => setTimeout(r, 1));
		const second = sendSubscriptionStartedOnce(ctx, sub);
		await new Promise((r) => setTimeout(r, 20));
		release();
		await Promise.all([first, second]);
		expect(sent).toHaveLength(1);
	});

	it("clears its marker when the send fails, so a retry can send", async () => {
		const { ctx } = stripeShop();
		const sent: SentEmail[] = [];
		let fail = true;
		(ctx as unknown as { email: unknown }).email = {
			async send(m: SentEmail) {
				if (fail) throw new Error("mail down");
				sent.push(m);
			},
		};
		const sub = {
			...baseSub,
			id: "s1",
			stripeSubscriptionId: "sub_123",
		} as unknown as Subscription;
		await sendSubscriptionStartedOnce(ctx, sub);
		expect(sent).toHaveLength(0);
		fail = false;
		await sendSubscriptionStartedOnce(ctx, sub);
		await sendSubscriptionStartedOnce(ctx, sub);
		expect(sent).toHaveLength(1);
	});

	it("is not sent for a subscription that already had its customer", async () => {
		const { ctx } = stripeShop();
		const sent = captureEmails(ctx);
		await sendStripeEvent(ctx, {
			...stripeSubscription("evt_u", "customer.subscription.updated", "cus_any"),
			data: {
				object: {
					...stripeSubscription("x", "x", "cus_any").data.object,
					id: "sub_123",
				},
			},
		});
		expect(sent.filter(isStarted)).toHaveLength(0);
	});

	it("goes out once for a provider subscription's first charge, not for its renewals", async () => {
		const { ctx, current } = acmeShop();
		const sent = captureEmails(ctx);
		const first = { id: "evt_first", orderDraftId: DRAFT_ID, paymentReference: "pay_first" };
		await deliverAcme(ctx, first);
		await deliverAcme(ctx, { ...first, id: "evt_first_again" });
		current.paymentReference = "pay_renewal";
		await deliverAcme(ctx, {
			id: "evt_renewal",
			orderDraftId: "",
			paymentReference: "pay_renewal",
		});

		const started = sent.filter(isStarted);
		expect(started).toHaveLength(1);
		expect(started[0]?.to).toBe("supporter@example.com");
		expect(await manageLinkIn(ctx, started[0])).toEqual({
			ok: true,
			subscriptionId: "acme:PLN_links",
		});
	});

	it("sends nothing, and fails nothing, without an email provider", async () => {
		const { ctx, getCol } = acmeShop();
		const first = { id: "evt_first", orderDraftId: DRAFT_ID, paymentReference: "pay_first" };
		expect((await deliverAcme(ctx, first)).status).toBe(200);
		expect(getCol("subscriptions").size).toBe(1);
	});

	it("takes the shop's own wording", () => {
		const email = composeSubscriptionStarted({
			customer: { firstName: "Wanjiru" },
			subscription: {
				...baseSub,
				id: "s1",
				stripeSubscriptionId: "sub_1",
			} as unknown as Subscription,
			productTitle: "Coffee box",
			siteName: "Shop",
			manageUrl: "https://shop.example/subscriptions/x",
			text: {
				"email.subscriptionStarted.subject": "Karibu to {product}",
				"email.subscriptionStarted.manage": "Simamia",
			},
		});
		expect(email.subject).toBe("Karibu to Coffee box");
		expect(email.html).toContain(">Simamia</a>");
	});
});

describe("the payment-failed email", () => {
	it("shows the Update payment method button with a signed link", async () => {
		const { ctx } = stripeShop();
		const sent = captureEmails(ctx);
		await handleInvoicePaymentFailed(ctx, {
			id: "in_failed_1",
			subscription: "sub_123",
			status: "open",
			billing_reason: "subscription_cycle",
			amount_paid: 0,
			amount_due: 300_000,
			currency: "kes",
			attempt_count: 1,
		} as unknown as Parameters<typeof handleInvoicePaymentFailed>[1]);

		expect(sent).toHaveLength(1);
		expect(sent[0]?.html).toContain("Update payment method");
		expect(await manageLinkIn(ctx, sent[0])).toEqual({ ok: true, subscriptionId: "sub_123" });
	});
});

// ── Providers ─────────────────────────────────────────────────────────────

const DRAFT_ID = "0123456789abcdef0123456789abcdef";

function subscriptionCart(sessionId: string): CartState {
	const cart = ticketCart(sessionId);
	cart.items = cart.items.map((item) => ({
		...item,
		subscriptionConfig: { interval: "month", intervalCount: 1 },
	}));
	return cart;
}

function acme(current: { paymentReference: string; subscription: ProviderSubscriptionInfo }) {
	const impl: PaymentProvider = {
		...createMockPaymentProvider({ id: "acme" }),
		webhookHeaders: ["x-acme-signature"],
		parseWebhookEvent(raw): NormalizedPaymentEvent {
			const body = JSON.parse(raw) as {
				id: string;
				orderDraftId: string;
				paymentReference: string;
			};
			return {
				type: "charge.succeeded",
				orderDraftId: body.orderDraftId,
				providerId: "acme",
				providerEventId: body.id,
				paymentReference: body.paymentReference,
				amount: 150_000,
				currency: "KES",
				customer: { email: "supporter@example.com" },
				subscription: current.subscription,
				raw: body,
			};
		},
		async getPaymentStatus() {
			return {
				status: "succeeded",
				paymentReference: current.paymentReference,
				amount: 150_000,
				currency: "KES",
				subscription: current.subscription,
			};
		},
	};
	return impl;
}

async function deliverAcme(ctx: PluginContext, body: unknown): Promise<Response> {
	const request = new Request("http://test/checkout/webhook", {
		method: "POST",
		headers: { "x-acme-signature": "signed" },
		body: JSON.stringify(body),
	});
	const routeCtx = { ...ctx, request } as unknown as RouteContext;
	return (await sandbox.routes["checkout/webhook"].handler(routeCtx, ctx)) as Response;
}

function acmeShop() {
	const current = {
		paymentReference: "pay_first",
		subscription: {
			providerSubscriptionId: "PLN_links",
			status: "active" as const,
			currentPeriodStart: "2026-01-01T00:00:00.000Z",
			currentPeriodEnd: "2026-02-01T00:00:00.000Z",
		},
	};
	registerPaymentProvider(acme(current));
	const h = makeRouteContext({
		"settings:paymentProvider": "acme",
		"settings:acmeSecretKey": "acme-key",
		"settings:acmeWebhookSecret": "test-secret",
	});
	h.ctx.kv.set(`draft:${DRAFT_ID}`, {
		cart: subscriptionCart("sess_links"),
		ttlMs: 900_000,
		createdAt: new Date().toISOString(),
	});
	return { ...h, current };
}

describe("a provider renewal", () => {
	it("sends the renewal email with a signed link, and none for a replayed webhook", async () => {
		const { ctx, current } = acmeShop();
		const sent = captureEmails(ctx);
		const first = { id: "evt_first", orderDraftId: DRAFT_ID, paymentReference: "pay_first" };
		expect((await deliverAcme(ctx, first)).status).toBe(200);

		current.paymentReference = "pay_renewal";
		const renewal = { id: "evt_renewal", orderDraftId: "", paymentReference: "pay_renewal" };
		expect((await deliverAcme(ctx, renewal)).status).toBe(200);
		expect((await deliverAcme(ctx, { ...renewal, id: "evt_renewal_again" })).status).toBe(200);

		const renewals = sent.filter((m) => m.subject.startsWith("Subscription renewed"));
		expect(renewals).toHaveLength(1);
		expect(renewals[0]?.to).toBe("supporter@example.com");
		expect(await manageLinkIn(ctx, renewals[0])).toEqual({
			ok: true,
			subscriptionId: "acme:PLN_links",
		});
	});
});
