/**
 * Provider-managed subscriptions: the first charge creates an order and a
 * local subscription; later charges are invoices, not orders. Flutterwave
 * uses one payment plan per subscription, so the plan id is the local key.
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
import { cancel, pause, resume } from "../src/subscriptions/lifecycle";
import {
	addSubscriptionInterval,
	findProviderSubscription,
	recordProviderSubscriptionInvoice,
	upsertProviderSubscription,
} from "../src/subscriptions/provider";
import type { CartState, Order, Subscription, SubscriptionInvoice } from "../src/types";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const DRAFT_ID = "0123456789abcdef0123456789abcdef";
const RENEWAL_DRAFT_ID = "fedcba9876543210fedcba9876543210";

function subscriptionCart(sessionId: string): CartState {
	const cart = ticketCart(sessionId);
	cart.items = cart.items.map((item) => ({
		...item,
		subscriptionConfig: { interval: "month", intervalCount: 1 },
	}));
	return cart;
}

function provider(current: { paymentReference: string; subscription: ProviderSubscriptionInfo }) {
	const base = createMockPaymentProvider({ id: "acme" });
	const impl: PaymentProvider = {
		...base,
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

async function deliver(ctx: PluginContext, payload: string): Promise<Response> {
	const request = new Request("http://test/checkout/webhook", {
		method: "POST",
		headers: { "x-acme-signature": "signed" },
		body: payload,
	});
	const routeCtx = { ...ctx, request } as unknown as RouteContext;
	return (await sandbox.routes["checkout/webhook"].handler(routeCtx, ctx)) as Response;
}

function setup(current: { paymentReference: string; subscription: ProviderSubscriptionInfo }) {
	registerPaymentProvider(provider(current));
	const harness = makeRouteContext({
		"settings:paymentProvider": "acme",
		"settings:acmeSecretKey": "acme-key",
		"settings:acmeWebhookSecret": "test-secret",
	});
	harness.ctx.kv.set(`draft:${DRAFT_ID}`, {
		cart: subscriptionCart("sess_sub"),
		ttlMs: 900_000,
		createdAt: new Date().toISOString(),
	});
	return harness;
}

function failNextPut(
	ctx: PluginContext,
	collectionName: "orders" | "subscriptions" | "subscription_invoices",
	matches: (row: Record<string, unknown>) => boolean = () => true,
) {
	let fail = true;
	ctx.storage = new Proxy(ctx.storage, {
		get(target, key) {
			const collection = Reflect.get(target, key);
			if (key !== collectionName) return collection;
			const check = (row: Record<string, unknown>) => {
				if (fail && matches(row)) {
					fail = false;
					throw new Error(`Simulated ${collectionName} write failure`);
				}
			};
			return {
				...collection,
				async put(id: string, row: Record<string, unknown>) {
					check(row);
					return collection.put(id, row);
				},
				async compareAndSet(id: string, revision: string, row: Record<string, unknown>) {
					check(row);
					return collection.compareAndSet(id, revision, row);
				},
			};
		},
	});
}

describe("addSubscriptionInterval", () => {
	it("clamps a month-end start to the last day of the next month", () => {
		expect(addSubscriptionInterval("2026-01-31T00:00:00.000Z", "month", 1)).toBe(
			"2026-02-28T00:00:00.000Z",
		);
	});

	it("adds weeks and years", () => {
		expect(addSubscriptionInterval("2026-01-01T00:00:00.000Z", "week", 2)).toBe(
			"2026-01-15T00:00:00.000Z",
		);
		expect(addSubscriptionInterval("2026-01-01T00:00:00.000Z", "year", 1)).toBe(
			"2027-01-01T00:00:00.000Z",
		);
	});
});

describe("provider-managed subscriptions", () => {
	it.each(["subscriptions", "orders"] as const)(
		"recovers the first charge when the %s write fails",
		async (collection) => {
			const current = {
				paymentReference: "pay_first",
				subscription: { providerSubscriptionId: "plan_recover", status: "active" as const },
			};
			const { ctx, getCol } = setup(current);
			failNextPut(
				ctx,
				collection,
				(row) => collection === "subscriptions" || Boolean(row.subscriptionIds),
			);
			const body = JSON.stringify({
				id: "evt_first",
				orderDraftId: DRAFT_ID,
				paymentReference: current.paymentReference,
			});

			expect((await deliver(ctx, body)).status).toBe(500);
			expect(getCol("orders").size).toBe(1);
			const retry = await deliver(ctx, body);
			expect(retry.status).toBe(200);
			const [order] = getCol("orders").values();
			const [sub] = getCol("subscriptions").values();
			expect(order?.subscriptionIds).toEqual([sub?.id]);
			expect(getCol("orders").size).toBe(1);
			expect(getCol("subscriptions").size).toBe(1);
			expect(getCol("subscription_invoices").size).toBe(0);
		},
	);

	it.each(["subscription_invoices", "subscriptions"] as const)(
		"retries a paid renewal when the %s write fails",
		async (collection) => {
			const current = {
				paymentReference: "pay_initial",
				subscription: {
					providerSubscriptionId: "plan_renewal",
					status: "active" as const,
					currentPeriodStart: "2026-01-01T00:00:00.000Z",
					currentPeriodEnd: "2026-02-01T00:00:00.000Z",
				},
			};
			const { ctx, getCol } = setup(current);
			expect(
				(
					await deliver(
						ctx,
						JSON.stringify({
							id: "evt_initial",
							orderDraftId: DRAFT_ID,
							paymentReference: current.paymentReference,
						}),
					)
				).status,
			).toBe(200);

			failNextPut(ctx, collection);
			current.paymentReference = "pay_renewal";
			const renewal = {
				id: "evt_renewal",
				orderDraftId: "",
				paymentReference: current.paymentReference,
			};
			expect((await deliver(ctx, JSON.stringify(renewal))).status).toBe(500);
			const retry = await deliver(ctx, JSON.stringify(renewal));
			expect(retry.status).toBe(200);
			expect(await retry.json()).toMatchObject({ renewal: true });
			expect(
				(await deliver(ctx, JSON.stringify({ ...renewal, id: "evt_renewal_reissued" }))).status,
			).toBe(200);

			const [sub] = getCol("subscriptions").values();
			expect(sub?.currentPeriodEnd).toBe("2026-03-01T00:00:00.000Z");
			expect(getCol("orders").size).toBe(1);
			expect(getCol("subscription_invoices").size).toBe(1);
		},
	);

	it("preserves a cancellation committed while a paid renewal is updating the subscription", async () => {
		const { ctx, getCol } = makeRouteContext({});
		const subscription = await upsertProviderSubscription(ctx, {
			providerId: "acme",
			providerSubscriptionId: "plan-race",
			customerId: "customer-1",
			productId: "product-1",
			status: "active",
			currency: "KES",
			unitAmount: 150_000,
			quantity: 1,
			interval: "month",
			intervalCount: 1,
			currentPeriodStart: "2026-01-01T00:00:00.000Z",
		});
		const canceledAt = "2026-02-01T00:00:00.000Z";
		let cancelBeforeWrite = true;
		ctx.storage = new Proxy(ctx.storage, {
			get(target, name, receiver) {
				const collection = Reflect.get(target, name, receiver);
				if (name !== "subscriptions") return collection;
				return {
					...collection,
					async compareAndSet(id: string, revision: string, next: Subscription) {
						if (cancelBeforeWrite) {
							cancelBeforeWrite = false;
							await collection.put(id, { ...subscription, status: "canceled", canceledAt });
						}
						return collection.compareAndSet(id, revision, next);
					},
				};
			},
		});

		const invoice = await recordProviderSubscriptionInvoice(ctx, {
			subscription,
			providerId: "acme",
			providerInvoiceId: "renewal-race",
			amount: 150_000,
			currency: "KES",
			periodStart: subscription.currentPeriodEnd,
		});
		expect(invoice.status).toBe("paid");
		expect(getCol("subscription_invoices").size).toBe(1);
		expect(getCol("subscriptions").get(subscription.id)).toMatchObject({
			status: "canceled",
			canceledAt,
			currentPeriodEnd: subscription.currentPeriodEnd,
		});
	});

	it("creates an order and a local subscription from the first charge", async () => {
		const current = {
			paymentReference: "pay_sub_1",
			subscription: {
				providerSubscriptionId: "plan_1",
				status: "active" as const,
				currentPeriodStart: "2026-01-01T00:00:00.000Z",
				currentPeriodEnd: "2026-02-01T00:00:00.000Z",
			},
		};
		const { ctx, getCol } = setup(current);

		const res = await deliver(
			ctx,
			JSON.stringify({
				id: "evt_sub_1",
				orderDraftId: DRAFT_ID,
				paymentReference: "pay_sub_1",
			}),
		);
		expect(res.status).toBe(200);

		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.subscriptionIds?.length).toBe(1);
		const sub = Array.from(getCol("subscriptions").values())[0] as Subscription;
		expect(sub).toMatchObject({
			stripeSubscriptionId: "acme:plan_1",
			providerId: "acme",
			providerSubscriptionId: "plan_1",
			customerId: order.customerId,
			status: "active",
			currency: "KES",
			interval: "month",
			intervalCount: 1,
			currentPeriodStart: "2026-01-01T00:00:00.000Z",
			currentPeriodEnd: "2026-02-01T00:00:00.000Z",
		});
		expect(sub.unitAmount).toEqual({ amount: 150_000, currency: "KES" });
		// No plan amount from the provider: renewals charge what the first payment did.
		expect(sub.renewalAmount).toEqual(order.total);
		expect(getCol("subscription_invoices").size).toBe(0);
	});

	it("records the provider's plan amount as the renewal amount", async () => {
		const current = {
			paymentReference: "pay_sub_plan",
			subscription: {
				providerSubscriptionId: "plan_amount",
				status: "active" as const,
				amount: 180_000,
				currency: "KES",
			},
		};
		const { ctx, getCol } = setup(current);
		const res = await deliver(
			ctx,
			JSON.stringify({ id: "evt_plan", orderDraftId: DRAFT_ID, paymentReference: "pay_sub_plan" }),
		);
		expect(res.status).toBe(200);
		const sub = Array.from(getCol("subscriptions").values())[0] as Subscription;
		expect(sub.renewalAmount).toEqual({ amount: 180_000, currency: "KES" });

		// A later upsert that doesn't know the amount keeps it.
		const again = await upsertProviderSubscription(ctx, {
			providerId: "acme",
			providerSubscriptionId: "plan_amount",
			customerId: sub.customerId,
			productId: sub.productId,
			status: "past_due",
			currency: "KES",
			unitAmount: 150_000,
			quantity: 1,
			interval: "month",
			intervalCount: 1,
		});
		expect(again.renewalAmount).toEqual({ amount: 180_000, currency: "KES" });
	});

	it("records a later charge as an invoice and does not create a second order", async () => {
		const current = {
			paymentReference: "pay_sub_1",
			subscription: {
				providerSubscriptionId: "plan_1",
				status: "active" as const,
				currentPeriodStart: "2026-01-01T00:00:00.000Z",
				currentPeriodEnd: "2026-02-01T00:00:00.000Z",
			},
		};
		const { ctx, getCol } = setup(current);

		await deliver(
			ctx,
			JSON.stringify({
				id: "evt_sub_1",
				orderDraftId: DRAFT_ID,
				paymentReference: "pay_sub_1",
			}),
		);
		expect(getCol("orders").size).toBe(1);

		current.paymentReference = "pay_sub_2";
		const res = await deliver(
			ctx,
			JSON.stringify({
				id: "evt_sub_2",
				orderDraftId: RENEWAL_DRAFT_ID,
				paymentReference: "pay_sub_2",
			}),
		);
		expect(res.status).toBe(200);
		expect(getCol("orders").size).toBe(1);

		const sub = Array.from(getCol("subscriptions").values())[0] as Subscription;
		expect(sub.currentPeriodStart).toBe("2026-02-01T00:00:00.000Z");
		expect(sub.currentPeriodEnd).toBe("2026-03-01T00:00:00.000Z");
		const invoice = Array.from(getCol("subscription_invoices").values())[0] as SubscriptionInvoice;
		expect(invoice).toMatchObject({
			stripeInvoiceId: "acme:pay_sub_2",
			providerId: "acme",
			providerInvoiceId: "pay_sub_2",
			subscriptionId: sub.id,
			status: "paid",
		});
		expect(invoice.amount).toEqual({ amount: 150_000, currency: "KES" });
	});

	it("does not extend the period twice for the same paid invoice", async () => {
		const { ctx } = makeRouteContext({});
		const sub = await upsertProviderSubscription(ctx, {
			providerId: "acme",
			providerSubscriptionId: "plan_dup",
			customerId: "cus_1",
			productId: "prod_1",
			status: "active",
			currency: "KES",
			unitAmount: 150_000,
			quantity: 1,
			interval: "month",
			intervalCount: 1,
			currentPeriodStart: "2026-01-01T00:00:00.000Z",
			currentPeriodEnd: "2026-02-01T00:00:00.000Z",
		});
		const first = await recordProviderSubscriptionInvoice(ctx, {
			subscription: sub,
			providerId: "acme",
			providerInvoiceId: "pay_dup",
			amount: 150_000,
			currency: "KES",
			status: "paid",
			periodStart: "2026-02-01T00:00:00.000Z",
		});
		const afterFirst = await findProviderSubscription(ctx, "acme", "plan_dup");
		expect(afterFirst?.currentPeriodEnd).toBe("2026-03-01T00:00:00.000Z");
		const second = await recordProviderSubscriptionInvoice(ctx, {
			subscription: afterFirst ?? sub,
			providerId: "acme",
			providerInvoiceId: "pay_dup",
			amount: 150_000,
			currency: "KES",
			status: "paid",
		});
		expect(second.id).toBe(first.id);
		const afterSecond = await findProviderSubscription(ctx, "acme", "plan_dup");
		expect(afterSecond?.currentPeriodEnd).toBe("2026-03-01T00:00:00.000Z");
	});

	it("applies a subscription.updated webhook to the local row", async () => {
		const base = createMockPaymentProvider({ id: "acme" });
		registerPaymentProvider({
			...base,
			webhookHeaders: ["x-acme-signature"],
			parseWebhookEvent(): NormalizedPaymentEvent {
				return {
					type: "subscription.updated",
					providerId: "acme",
					providerEventId: "sub-cancel-1",
					providerSubscriptionId: "plan_1",
					status: "canceled",
					canceledAt: "2026-02-01T00:00:00.000Z",
					raw: {},
				};
			},
		});
		const { ctx, getCol } = makeRouteContext({
			"settings:paymentProvider": "acme",
			"settings:acmeSecretKey": "acme-key",
			"settings:acmeWebhookSecret": "test-secret",
		});
		const sub = await upsertProviderSubscription(ctx, {
			providerId: "acme",
			providerSubscriptionId: "plan_1",
			customerId: "cus_1",
			productId: "prod_1",
			status: "active",
			currency: "KES",
			unitAmount: 150_000,
			quantity: 1,
			interval: "month",
			intervalCount: 1,
		});

		const res = await deliver(ctx, JSON.stringify({ cancel: true }));
		expect(res.status).toBe(200);
		const stored = getCol("subscriptions").get(sub.id) as Subscription;
		expect(stored.status).toBe("canceled");
		expect(stored.canceledAt).toBe("2026-02-01T00:00:00.000Z");
	});

	it("records a renewal when the webhook has no draft or plan field", async () => {
		const base = createMockPaymentProvider({ id: "acme" });
		registerPaymentProvider({
			...base,
			webhookHeaders: ["x-acme-signature"],
			parseWebhookEvent(raw): NormalizedPaymentEvent {
				const body = JSON.parse(raw) as { id: string; paymentReference: string };
				return {
					type: "charge.succeeded",
					orderDraftId: "",
					providerId: "acme",
					providerEventId: body.id,
					paymentReference: body.paymentReference,
					amount: 150_000,
					currency: "KES",
					customer: { email: "supporter@example.com" },
					raw: body,
				};
			},
			async getPaymentStatus() {
				return {
					status: "succeeded",
					paymentReference: "pay_renewal_no_draft",
					amount: 150_000,
					currency: "KES",
					subscription: {
						providerSubscriptionId: "plan_1",
						status: "active" as const,
					},
				};
			},
		});
		const { ctx, getCol } = makeRouteContext({
			"settings:paymentProvider": "acme",
			"settings:acmeSecretKey": "acme-key",
			"settings:acmeWebhookSecret": "test-secret",
		});
		await upsertProviderSubscription(ctx, {
			providerId: "acme",
			providerSubscriptionId: "plan_1",
			customerId: "cus_1",
			productId: "prod_1",
			status: "active",
			currency: "KES",
			unitAmount: 150_000,
			quantity: 1,
			interval: "month",
			intervalCount: 1,
			currentPeriodStart: "2026-01-01T00:00:00.000Z",
			currentPeriodEnd: "2026-02-01T00:00:00.000Z",
		});

		const res = await deliver(
			ctx,
			JSON.stringify({ id: "evt_no_draft", paymentReference: "pay_renewal_no_draft" }),
		);
		expect(res.status).toBe(200);
		expect(getCol("orders").size).toBe(0);
		expect(getCol("subscription_invoices").size).toBe(1);
		const sub = Array.from(getCol("subscriptions").values())[0] as Subscription;
		expect(sub.currentPeriodEnd).toBe("2026-03-01T00:00:00.000Z");
	});

	it("ignores a charge with no draft and no subscription", async () => {
		const base = createMockPaymentProvider({ id: "acme" });
		registerPaymentProvider({
			...base,
			webhookHeaders: ["x-acme-signature"],
			parseWebhookEvent(raw): NormalizedPaymentEvent {
				const body = JSON.parse(raw) as { id: string; paymentReference: string };
				return {
					type: "charge.succeeded",
					orderDraftId: "",
					providerId: "acme",
					providerEventId: body.id,
					paymentReference: body.paymentReference,
					amount: 150_000,
					currency: "KES",
					customer: { email: "someone@example.com" },
					raw: body,
				};
			},
			async getPaymentStatus() {
				return {
					status: "succeeded",
					paymentReference: "pay_other",
					amount: 150_000,
					currency: "KES",
				};
			},
		});
		const { ctx, getCol } = makeRouteContext({
			"settings:paymentProvider": "acme",
			"settings:acmeSecretKey": "acme-key",
			"settings:acmeWebhookSecret": "test-secret",
		});

		const res = await deliver(
			ctx,
			JSON.stringify({ id: "evt_other", paymentReference: "pay_other" }),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ received: true, ignored: "no_draft" });
		expect(getCol("orders").size).toBe(0);
		expect(getCol("subscriptions").size).toBe(0);
	});

	it("does not hand a provider's plan id to another provider", async () => {
		const current = {
			paymentReference: "pay_sub_1",
			subscription: {
				providerSubscriptionId: "plan_1",
				status: "active" as const,
			},
		};
		const { ctx, getCol } = setup(current);
		await deliver(
			ctx,
			JSON.stringify({
				id: "evt_sub_1",
				orderDraftId: DRAFT_ID,
				paymentReference: "pay_sub_1",
			}),
		);
		expect(await findProviderSubscription(ctx, "acme", "plan_1")).not.toBeNull();
		expect(await findProviderSubscription(ctx, "other", "plan_1")).toBeNull();
		expect(getCol("subscriptions").size).toBe(1);
	});
});

describe("subscription checkout guards", () => {
	it("refuses a subscription cart with vendor-owned items", async () => {
		const current = {
			paymentReference: "pay_guard",
			subscription: { providerSubscriptionId: "plan_guard", status: "active" as const },
		};
		registerPaymentProvider(provider(current));
		const { ctx, getCol } = makeRouteContext({
			"settings:paymentProvider": "acme",
			"settings:checkoutMode": "hosted",
			"settings:acmeSecretKey": "acme-key",
			"settings:acmeWebhookSecret": "test-secret",
		});
		getCol("vendors").set("v1", {
			id: "v1",
			name: "Vendor One",
			paymentAccounts: { acme: { accountReference: "ACME_V1", status: "active" } },
		});
		const sessionId = `sess_guard_${Math.random()}`;
		const cart = subscriptionCart(sessionId);
		cart.items = cart.items.map((item) => ({
			...item,
			productId: `${item.productId}:v1`,
			vendorId: "v1",
		}));
		await ctx.kv.set(`cart:${sessionId}`, cart);
		const routeCtx = {
			...ctx,
			request: new Request("http://test/checkout/create-session", {
				method: "POST",
				headers: { Cookie: `dashcommerce_sid=${sessionId}` },
			}),
			input: {},
		} as unknown as RouteContext;
		const res = (await sandbox.routes["checkout/create-session"].handler(
			routeCtx,
			ctx,
		)) as Response;
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ code: "subscription_vendor_items" });
	});
});

describe("provider-managed lifecycle", () => {
	it("cancels and resumes through the provider, not Stripe", async () => {
		const calls: Array<{ action: string; id: string }> = [];
		const base = createMockPaymentProvider({ id: "acme" });
		registerPaymentProvider({
			...base,
			async cancelSubscription(_ctx, input) {
				calls.push({ action: "cancel", id: input.providerSubscriptionId });
				return {
					providerSubscriptionId: input.providerSubscriptionId,
					status: "canceled" as const,
					canceledAt: "2026-02-01T00:00:00.000Z",
				};
			},
			async resumeSubscription(_ctx, input) {
				calls.push({ action: "resume", id: input.providerSubscriptionId });
				return {
					providerSubscriptionId: input.providerSubscriptionId,
					status: "active" as const,
				};
			},
		});
		const { ctx, getCol } = makeRouteContext({
			"settings:paymentProvider": "acme",
			"settings:acmeSecretKey": "acme-key",
		});
		const sub = await upsertProviderSubscription(ctx, {
			providerId: "acme",
			providerSubscriptionId: "plan_1",
			customerId: "cus_1",
			productId: "prod_1",
			status: "active",
			currency: "KES",
			unitAmount: 150_000,
			quantity: 1,
			interval: "month",
			intervalCount: 1,
		});

		const canceled = await cancel(ctx, { subscriptionId: sub.id, mode: "immediate" });
		expect(canceled.status).toBe("canceled");
		expect(calls).toEqual([{ action: "cancel", id: "plan_1" }]);
		expect((getCol("subscriptions").get(sub.id) as Subscription).status).toBe("canceled");

		const resumed = await resume(ctx, { subscriptionId: sub.id });
		expect(resumed.status).toBe("active");
		expect(calls).toEqual([
			{ action: "cancel", id: "plan_1" },
			{ action: "resume", id: "plan_1" },
		]);
		expect((getCol("subscriptions").get(sub.id) as Subscription).status).toBe("active");
	});

	it("refuses to pause a provider-managed subscription", async () => {
		const base = createMockPaymentProvider({ id: "acme" });
		registerPaymentProvider(base);
		const { ctx } = makeRouteContext({
			"settings:paymentProvider": "acme",
			"settings:acmeSecretKey": "acme-key",
		});
		const sub = await upsertProviderSubscription(ctx, {
			providerId: "acme",
			providerSubscriptionId: "plan_1",
			customerId: "cus_1",
			productId: "prod_1",
			status: "active",
			currency: "KES",
			unitAmount: 150_000,
			quantity: 1,
			interval: "month",
			intervalCount: 1,
		});
		await expect(pause(ctx, { subscriptionId: sub.id })).rejects.toThrow(
			/does not support pausing/i,
		);
	});
});
