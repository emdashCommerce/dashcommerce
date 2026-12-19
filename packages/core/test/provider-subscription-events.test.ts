/**
 * Subscription events from a provider whose own subscription id differs
 * from the id core stores (Paystack: core stores the plan code, Paystack
 * names the subscription by its `SUB_…` code), events that arrive before
 * the first payment creates the subscription, and what the admin sees.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { cronHandler } from "../src/hooks/cron";
import {
	CheckoutRefusedError,
	type NormalizedPaymentEvent,
	type PaymentProvider,
	type ProviderSubscriptionActionInput,
	type ProviderSubscriptionInfo,
	SubscriptionActionRefusedError,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import { subscriptionsPublicRoutes } from "../src/routes/subscriptions-public";
import sandbox from "../src/sandbox-entry";
import { cancel } from "../src/subscriptions/lifecycle";
import {
	findProviderSubscription,
	upsertProviderSubscription,
} from "../src/subscriptions/provider";
import { issueToken } from "../src/subscriptions/tokens";
import type { CartState, Order, Subscription } from "../src/types";
import { ADMIN_USER, makeRouteContext, ticketCart } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const DRAFT_ID = "0123456789abcdef0123456789abcdef";
const SETTINGS = {
	"settings:paymentProvider": "acme",
	"settings:acmeSecretKey": "acme-key",
	"settings:acmeWebhookSecret": "test-secret",
};

type SubscriptionEvent = Extract<NormalizedPaymentEvent, { type: "subscription.updated" }>;

/** An event as the provider would send it; the webhook body names which one. */
function subscriptionEvent(fields: Partial<SubscriptionEvent>): SubscriptionEvent {
	return {
		type: "subscription.updated",
		providerId: "acme",
		providerEventId: "evt_sub",
		status: "active",
		raw: {},
		...fields,
	};
}

const FIRST_PAYMENT: ProviderSubscriptionInfo = {
	providerSubscriptionId: "PLN_1",
	status: "active",
	amount: 150_000,
	currency: "KES",
	interval: "month",
	intervalCount: 1,
};

/**
 * A provider whose webhook body is the normalised event itself, or
 * `{ charge: true }` for the first payment of the subscription.
 */
function acme(overrides: Partial<PaymentProvider> = {}): PaymentProvider {
	return {
		...createMockPaymentProvider({ id: "acme" }),
		label: "Acme Pay",
		webhookHeaders: ["x-acme-signature"],
		parseWebhookEvent(raw): NormalizedPaymentEvent {
			const body = JSON.parse(raw) as { charge?: boolean } & Partial<SubscriptionEvent>;
			if (!body.charge) return subscriptionEvent(body);
			return {
				type: "charge.succeeded",
				orderDraftId: DRAFT_ID,
				providerId: "acme",
				providerEventId: "evt_charge",
				paymentReference: "ref_first",
				amount: 150_000,
				currency: "KES",
				customer: { email: "supporter@example.com" },
				subscription: FIRST_PAYMENT,
				raw: body,
			};
		},
		...overrides,
	};
}

async function deliver(ctx: PluginContext, body: unknown): Promise<Response> {
	const request = new Request("http://test/checkout/webhook", {
		method: "POST",
		headers: { "x-acme-signature": "signed" },
		body: JSON.stringify(body),
	});
	const routeCtx = { ...ctx, request } as unknown as RouteContext;
	return (await sandbox.routes["checkout/webhook"].handler(routeCtx, ctx)) as Response;
}

function subscriptionCart(sessionId: string): CartState {
	const cart = ticketCart(sessionId);
	cart.items = cart.items.map((item) => ({
		...item,
		subscriptionConfig: { interval: "month", intervalCount: 1 },
	}));
	return cart;
}

function localSubscription(ctx: PluginContext, extra: Partial<Subscription> = {}) {
	return upsertProviderSubscription(ctx, {
		providerId: "acme",
		providerSubscriptionId: "PLN_1",
		customerId: "cus_1",
		productId: "prod_1",
		status: "active",
		currency: "KES",
		unitAmount: 150_000,
		quantity: 1,
		interval: "month",
		intervalCount: 1,
		...(extra as object),
	});
}

async function callAdmin(
	ctx: PluginContext,
	route: "admin/subscriptions" | "admin/subscriptions/action",
	input?: Record<string, unknown>,
) {
	const routeCtx = {
		request: new Request(`http://test/${route}`, { method: input ? "POST" : "GET" }),
		input,
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const handler = adminApiRoutes[route].handler as (
		r: RouteContext,
		c: PluginContext,
	) => Promise<unknown>;
	const res = (await handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("subscription events named by the provider's own id", () => {
	it("stores the provider's id and token, and matches a later event that names only the id", async () => {
		registerPaymentProvider(acme());
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		const sub = await localSubscription(ctx);

		const created = await deliver(ctx, {
			providerEventId: "evt_create",
			providerSubscriptionId: "PLN_1",
			providerSubscriptionRef: "SUB_1",
			providerSubscriptionToken: "tok_1",
		});
		expect(created.status).toBe(200);
		let stored = getCol("subscriptions").get(sub.id) as Subscription;
		expect(stored.providerSubscriptionRef).toBe("SUB_1");
		expect(stored.providerSubscriptionToken).toBe("tok_1");

		// A failed renewal names only the provider's own id.
		const failed = await deliver(ctx, {
			providerEventId: "evt_failed",
			providerSubscriptionRef: "SUB_1",
			status: "past_due",
		});
		expect(await failed.json()).toEqual({ received: true, subscriptionId: sub.id });
		stored = getCol("subscriptions").get(sub.id) as Subscription;
		expect(stored.status).toBe("past_due");
		expect(stored.providerSubscriptionToken).toBe("tok_1");
	});

	it("leaves a cancelled subscription cancelled, and sets canceledAt only on a cancellation", async () => {
		registerPaymentProvider(acme());
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		const sub = await localSubscription(ctx);

		await deliver(ctx, {
			providerEventId: "evt_not_renew",
			providerSubscriptionId: "PLN_1",
			cancelAtPeriodEnd: true,
			canceledAt: "2026-02-01T00:00:00.000Z",
		});
		let stored = getCol("subscriptions").get(sub.id) as Subscription;
		expect(stored.cancelAtPeriodEnd).toBe(true);
		expect(stored.canceledAt).toBeUndefined();

		await deliver(ctx, {
			providerEventId: "evt_disable",
			providerSubscriptionId: "PLN_1",
			status: "canceled",
		});
		await deliver(ctx, {
			providerEventId: "evt_late",
			providerSubscriptionId: "PLN_1",
			status: "active",
		});
		stored = getCol("subscriptions").get(sub.id) as Subscription;
		expect(stored.status).toBe("canceled");
		expect(stored.canceledAt).toBeString();
	});

	it("answers an event for a subscription it can't match with 200, and doesn't keep it", async () => {
		registerPaymentProvider(acme());
		const { ctx } = makeRouteContext(SETTINGS);

		const res = await deliver(ctx, { providerEventId: "evt_x", providerSubscriptionRef: "SUB_9" });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ received: true, orphan: true });
		expect(await ctx.kv.list("subscription:pending:")).toEqual([]);
	});
});

describe("subscription events that arrive before the first payment", () => {
	it("keeps the event and applies it when the first payment creates the subscription", async () => {
		registerPaymentProvider(acme());
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		await ctx.kv.set(`draft:${DRAFT_ID}`, {
			cart: subscriptionCart("sess_early"),
			ttlMs: 900_000,
			createdAt: new Date().toISOString(),
		});

		const early = await deliver(ctx, {
			providerEventId: "evt_create",
			providerSubscriptionId: "PLN_1",
			providerSubscriptionRef: "SUB_1",
			providerSubscriptionToken: "tok_1",
		});
		expect(await early.json()).toEqual({ received: true, orphan: true, held: true });

		const charge = await deliver(ctx, { charge: true });
		expect(charge.status).toBe(200);

		const sub = (await findProviderSubscription(ctx, "acme", "PLN_1")) as Subscription;
		expect(sub.providerSubscriptionRef).toBe("SUB_1");
		expect(sub.providerSubscriptionToken).toBe("tok_1");
		const order = [...getCol("orders").values()][0] as Order;
		expect(order.subscriptionIds).toEqual([sub.id]);
		expect(await ctx.kv.list("subscription:pending:")).toEqual([]);
	});

	it("keeps an event once, however often the provider repeats it", async () => {
		registerPaymentProvider(acme());
		const { ctx } = makeRouteContext(SETTINGS);
		const event = { providerEventId: "evt_create", providerSubscriptionId: "PLN_1" };

		await deliver(ctx, event);
		await deliver(ctx, { ...event, providerEventId: "evt_create" });
		const [held] = await ctx.kv.list("subscription:pending:");
		expect((held?.value as { events: unknown[] }).events).toHaveLength(1);
	});

	it("forgets kept events after a week with no subscription", async () => {
		registerPaymentProvider(acme());
		const { ctx } = makeRouteContext(SETTINGS);
		await ctx.kv.set("subscription:pending:acme:PLN_gone", {
			events: [subscriptionEvent({ providerSubscriptionId: "PLN_gone" })],
			createdAt: "2026-01-01T00:00:00.000Z",
			expiresAt: "2026-01-08T00:00:00.000Z",
		});

		await cronHandler({ name: "sweep-stock-locks" } as Parameters<typeof cronHandler>[0], ctx);
		expect(await ctx.kv.list("subscription:pending:")).toEqual([]);
	});
});

describe("subscription actions", () => {
	it("passes the provider's id and token back to the provider, and stores what it reports", async () => {
		const calls: ProviderSubscriptionActionInput[] = [];
		registerPaymentProvider(
			acme({
				capabilities: { subscriptions: true, subscriptionCancel: "period_end" },
				async cancelSubscription(_ctx, input) {
					calls.push(input);
					return {
						providerSubscriptionId: input.providerSubscriptionId,
						status: "active",
						cancelAtPeriodEnd: true,
						providerSubscriptionToken: "tok_2",
					};
				},
			}),
		);
		const { ctx, getCol } = makeRouteContext(SETTINGS);
		const sub = await localSubscription(ctx);
		await deliver(ctx, {
			providerSubscriptionId: "PLN_1",
			providerSubscriptionRef: "SUB_1",
			providerSubscriptionToken: "tok_1",
		});

		await cancel(ctx, { subscriptionId: sub.id, mode: "at_period_end" });
		expect(calls).toEqual([
			{
				providerSubscriptionId: "PLN_1",
				providerSubscriptionRef: "SUB_1",
				providerSubscriptionToken: "tok_1",
				atPeriodEnd: true,
			},
		]);
		const stored = getCol("subscriptions").get(sub.id) as Subscription;
		expect(stored.cancelAtPeriodEnd).toBe(true);
		expect(stored.providerSubscriptionToken).toBe("tok_2");
	});

	it("answers 409 with the provider's reason when it refuses an action", async () => {
		registerPaymentProvider(
			acme({
				async cancelSubscription() {
					throw new SubscriptionActionRefusedError("Subscription is already inactive");
				},
			}),
		);
		const { ctx } = makeRouteContext(SETTINGS);
		const sub = await localSubscription(ctx);

		const res = await callAdmin(ctx, "admin/subscriptions/action", {
			id: sub.id,
			action: "cancel",
			mode: "immediate",
		});
		expect(res).toEqual({
			status: 409,
			body: { error: "Subscription is already inactive", code: "subscription_action_refused" },
		});
	});

	it("answers 409 when the provider has no such action", async () => {
		registerPaymentProvider(acme());
		const { ctx } = makeRouteContext(SETTINGS);
		const sub = await localSubscription(ctx);

		const res = await callAdmin(ctx, "admin/subscriptions/action", {
			id: sub.id,
			action: "pause",
		});
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("subscription_action_refused");
	});
});

describe("customer portal actions", () => {
	async function portal(
		ctx: PluginContext,
		route: "subscriptions/cancel" | "subscriptions/resume",
		subscriptionId: string,
	) {
		const token = await issueToken(ctx, { subscriptionId, ttlMs: 60_000 });
		const handler = subscriptionsPublicRoutes[route].handler as (
			r: RouteContext,
			c: PluginContext,
		) => Promise<unknown>;
		const res = (await handler(
			{
				request: new Request(`http://test/${route}`, { method: "POST" }),
				input: { token },
			} as unknown as RouteContext,
			ctx,
		)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	it("tells the customer's page whether Resume is possible", async () => {
		registerPaymentProvider(acme());
		const { ctx } = makeRouteContext(SETTINGS);
		const sub = await localSubscription(ctx);
		const token = await issueToken(ctx, {
			subscriptionId: sub.stripeSubscriptionId,
			ttlMs: 60_000,
		});
		const res = (await (
			subscriptionsPublicRoutes["subscriptions/state"].handler as (
				r: RouteContext,
				c: PluginContext,
			) => Promise<unknown>
		)(
			{
				request: new Request(`http://test/subscriptions/state?token=${encodeURIComponent(token)}`),
				input: {},
			} as unknown as RouteContext,
			ctx,
		)) as Response;
		const body = (await res.json()) as { subscription: Record<string, unknown> };
		expect(body.subscription.canResume).toBe(false);
		expect(body.subscription).not.toHaveProperty("providerSubscriptionToken");
	});

	it("answers 409 with the provider's reason when it refuses a cancel or resume", async () => {
		registerPaymentProvider(
			acme({
				async cancelSubscription() {
					throw new SubscriptionActionRefusedError("Subscription is already inactive");
				},
				async resumeSubscription() {
					throw new SubscriptionActionRefusedError("Subscription cannot be reactivated");
				},
			}),
		);
		const { ctx } = makeRouteContext(SETTINGS);
		const sub = await localSubscription(ctx);

		expect(await portal(ctx, "subscriptions/cancel", sub.stripeSubscriptionId)).toEqual({
			status: 409,
			body: { error: "Subscription is already inactive", code: "subscription_action_refused" },
		});
		expect(await portal(ctx, "subscriptions/resume", sub.stripeSubscriptionId)).toEqual({
			status: 409,
			body: { error: "Subscription cannot be reactivated", code: "subscription_action_refused" },
		});
	});
});

describe("admin subscription list", () => {
	it("leaves out the provider's token and lists the cancel options the provider supports", async () => {
		registerPaymentProvider(
			acme({ capabilities: { subscriptions: true, subscriptionCancel: "period_end" } }),
		);
		const { ctx } = makeRouteContext(SETTINGS);
		await localSubscription(ctx);
		await deliver(ctx, {
			providerSubscriptionId: "PLN_1",
			providerSubscriptionRef: "SUB_1",
			providerSubscriptionToken: "tok_1",
		});

		const res = await callAdmin(ctx, "admin/subscriptions");
		const [row] = res.body.items as Array<Record<string, unknown>>;
		expect(row).not.toHaveProperty("providerSubscriptionToken");
		expect(row?.providerSubscriptionRef).toBe("SUB_1");
		expect(row?.providerLabel).toBe("Acme Pay");
		expect(row?.cancelOptions).toEqual(["at_period_end"]);
	});

	it("offers only Cancel now for a provider that cancels at once", async () => {
		registerPaymentProvider(acme());
		const { ctx } = makeRouteContext(SETTINGS);
		await localSubscription(ctx);

		const res = await callAdmin(ctx, "admin/subscriptions");
		const [row] = res.body.items as Array<Record<string, unknown>>;
		expect(row?.cancelOptions).toEqual(["immediate"]);
	});

	it("says whether the provider can resume a subscription", async () => {
		registerPaymentProvider(acme());
		const { ctx } = makeRouteContext(SETTINGS);
		await localSubscription(ctx);
		const listed = async () =>
			(
				(await callAdmin(ctx, "admin/subscriptions")).body.items as Array<Record<string, unknown>>
			)[0];

		expect((await listed())?.canResume).toBe(false);

		registerPaymentProvider(
			acme({
				async resumeSubscription(_ctx, input) {
					return { providerSubscriptionId: input.providerSubscriptionId, status: "active" };
				},
			}),
			{ override: true },
		);
		expect((await listed())?.canResume).toBe(true);
	});
});

describe("create-session when the provider refuses the cart", () => {
	it("answers 409 with the provider's message for the shopper", async () => {
		registerPaymentProvider(
			acme({
				async initCheckout(): Promise<never> {
					throw new CheckoutRefusedError("Coupons can't be used on a subscription.");
				},
			}),
		);
		const { ctx } = makeRouteContext({ ...SETTINGS, "settings:checkoutMode": "hosted" });
		await ctx.kv.set("cart:sess_refused", ticketCart("sess_refused"));
		const routeCtx = {
			...ctx,
			request: new Request("http://test/checkout/create-session", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Cookie: "dashcommerce_sid=sess_refused",
				},
			}),
			input: { customerEmail: "supporter@example.com" },
		} as unknown as RouteContext;
		const res = (await sandbox.routes["checkout/create-session"].handler(
			routeCtx,
			ctx,
		)) as Response;
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({
			error: "Coupons can't be used on a subscription.",
			code: "checkout_refused",
		});
	});
});
