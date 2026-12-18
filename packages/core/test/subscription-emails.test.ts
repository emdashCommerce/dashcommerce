/**
 * Every subscription email carries a signed link to the subscription's own
 * page, whatever the provider: renewals on Stripe and on providers, and the
 * payment-failed email. A replayed webhook sends no second renewal email.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	type NormalizedPaymentEvent,
	type PaymentProvider,
	type ProviderSubscriptionInfo,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import { handleInvoicePaymentFailed } from "../src/subscriptions/dunning";
import { verifyToken } from "../src/subscriptions/tokens";
import type { CartState } from "../src/types";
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
			const body = JSON.parse(raw) as { id: string; orderDraftId: string; paymentReference: string };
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
