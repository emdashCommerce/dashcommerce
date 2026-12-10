/**
 * A paid Stripe subscription checkout sends `checkout.session.completed`
 * (which links the Stripe customer id to the local customer) and
 * `customer.subscription.created`, which finds that customer by its
 * Stripe customer id. EmDash refuses a lookup on a field the collection
 * doesn't index, so `customers.stripeCustomerId` must be indexed.
 *
 * Stripe doesn't guarantee the order of those events, nor of
 * `invoice.paid` and `payment_intent.succeeded` for the first invoice.
 * Whatever the order, the checkout gets exactly one first-period order
 * (so the thank-you page confirms it) and the subscription its customer.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { resetPaymentProviders } from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { Customer, Order, Subscription } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const whsec = "whsec_test_subscription";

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

/** A Stripe hosted-checkout shop with a digital monthly plan in the cart. */
async function planShop() {
	const h = makeRouteContext(
		{
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "hosted",
			"settings:stripeSecretKey": "sk_test_sub",
			"settings:stripeWebhookSecret": whsec,
			"settings:storeCurrency": "KES",
			"settings:currencies": ["KES"],
		},
		async (url, init) => {
			if (url.endsWith("/v1/checkout/sessions") && init?.method === "POST") {
				return new Response(
					JSON.stringify({
						id: "cs_test_plan",
						object: "checkout.session",
						mode: "subscription",
						url: "https://checkout.stripe.com/c/cs_test_plan",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			// The payments of an invoice (API 2025-03-31 and later): the first
			// invoice was paid by pi_test_first; a trial's has none.
			if (url.includes("/v1/invoice_payments") && init?.method === "GET") {
				const invoice = new URL(url).searchParams.get("invoice");
				const data =
					invoice === "in_test_first"
						? [
								{
									status: "paid",
									payment: { type: "payment_intent", payment_intent: "pi_test_first" },
								},
							]
						: [];
				return new Response(JSON.stringify({ object: "list", data }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/v1/invoices/") && init?.method === "GET") {
				return new Response(JSON.stringify({ id: "in_test_trial", payment_intent: null }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			throw new Error(`Unexpected request: ${init?.method} ${url}`);
		},
	);
	(h.ctx as unknown as { content: unknown }).content = {
		async get(collection: string, id: string) {
			if (collection !== "products" || id !== "prod_plan") return null;
			return {
				id: "prod_plan",
				status: "published",
				data: {
					title: "Supporter plan",
					type: "subscription",
					prices: { KES: { amount: 50000 } },
					is_virtual: true,
					manage_stock: false,
					subscription_config: { interval: "month", intervalCount: 1 },
				},
			};
		},
	};
	const kes = (amount: number) => ({ amount, currency: "KES" });
	const address = { line1: "Ngong Road", city: "Nairobi", country: "KE" };
	await h.ctx.kv.set("cart:sess_plan", {
		sessionId: "sess_plan",
		currency: "KES",
		customerEmail: "member@example.com",
		billingAddress: address,
		items: [
			{
				lineId: "line_1",
				productId: "prod_plan",
				quantity: 1,
				title: "Supporter plan",
				isDigital: true,
				unitPrice: kes(50000),
				lineSubtotal: kes(50000),
				subscriptionConfig: { interval: "month", intervalCount: 1 },
			},
		],
		coupons: [],
		taxLines: [],
		subtotal: kes(50000),
		discountTotal: kes(0),
		shippingTotal: kes(0),
		taxTotal: kes(0),
		total: kes(50000),
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	});
	const request = new Request("http://test/checkout/create-session", {
		method: "POST",
		headers: { "Content-Type": "application/json", Cookie: "dashcommerce_sid=sess_plan" },
		body: JSON.stringify({ customerEmail: "member@example.com" }),
	});
	const routeCtx = {
		...h.ctx,
		request,
		input: { customerEmail: "member@example.com" },
	} as unknown as RouteContext;
	const res = (await sandbox.routes["checkout/create-session"].handler(
		routeCtx,
		h.ctx,
	)) as Response;
	const body = (await res.json()) as { orderDraftId?: string; error?: string };
	if (!body.orderDraftId) throw new Error(`create-session failed: ${body.error ?? res.status}`);
	return { ...h, draftId: body.orderDraftId };
}

const subscriptionObject = {
	id: "sub_test_plan",
	object: "subscription",
	customer: "cus_test_member",
	status: "active",
	cancel_at_period_end: false,
	current_period_start: 1_764_547_200,
	current_period_end: 1_767_225_600,
	metadata: { dashcommerceProductId: "prod_plan" },
	items: {
		data: [
			{
				quantity: 1,
				price: {
					currency: "kes",
					unit_amount: 50000,
					recurring: { interval: "month", interval_count: 1 },
				},
			},
		],
	},
};

describe("a paid Stripe subscription checkout", () => {
	it("records the subscription against the customer the session linked", async () => {
		const { ctx, getCol, draftId } = await planShop();

		const completed = await sendStripeEvent(ctx, {
			id: "evt_session_completed",
			type: "checkout.session.completed",
			data: {
				object: {
					id: "cs_test_plan",
					object: "checkout.session",
					mode: "subscription",
					payment_status: "paid",
					customer: "cus_test_member",
					subscription: "sub_test_plan",
					metadata: { orderDraftId: draftId },
					customer_details: { email: "member@example.com" },
				},
			},
		});
		expect(completed.status).toBe(200);
		const customers = [...getCol("customers").entries()];
		expect(customers).toHaveLength(1);
		const [customerId, customer] = customers[0] as [string, Customer];
		expect(customer.stripeCustomerId).toBe("cus_test_member");

		// Before the index, this answered 500 "Cannot query on non-indexed
		// field 'stripeCustomerId'" and Stripe kept retrying.
		const created = await sendStripeEvent(ctx, {
			id: "evt_subscription_created",
			type: "customer.subscription.created",
			data: { object: subscriptionObject },
		});
		expect(created.status).toBe(200);
		const subs = [...getCol("subscriptions").values()] as unknown as Subscription[];
		expect(subs).toHaveLength(1);
		expect(subs[0]?.stripeSubscriptionId).toBe("sub_test_plan");
		expect(subs[0]?.customerId).toBe(customerId);
		expect(subs[0]?.status).toBe("active");
	});

	it("keeps the customer on a later customer.subscription.updated", async () => {
		const { ctx, getCol, draftId } = await planShop();
		await sendStripeEvent(ctx, {
			id: "evt_session_completed_2",
			type: "checkout.session.completed",
			data: {
				object: {
					id: "cs_test_plan",
					object: "checkout.session",
					mode: "subscription",
					payment_status: "paid",
					customer: "cus_test_member",
					subscription: "sub_test_plan",
					metadata: { orderDraftId: draftId },
					customer_details: { email: "member@example.com" },
				},
			},
		});
		const updated = await sendStripeEvent(ctx, {
			id: "evt_subscription_updated",
			type: "customer.subscription.updated",
			data: { object: { ...subscriptionObject, cancel_at_period_end: true } },
		});
		expect(updated.status).toBe(200);
		const subs = [...getCol("subscriptions").values()] as unknown as Subscription[];
		expect(subs).toHaveLength(1);
		expect(subs[0]?.customerId).not.toBe("");
		expect(subs[0]?.cancelAtPeriodEnd).toBe(true);
	});
});

function sessionCompleted(eventId: string, draftId: string, paymentStatus = "paid") {
	return {
		id: eventId,
		type: "checkout.session.completed",
		data: {
			object: {
				id: "cs_test_plan",
				object: "checkout.session",
				mode: "subscription",
				payment_status: paymentStatus,
				amount_total: paymentStatus === "paid" ? 50000 : 0,
				currency: "kes",
				customer: "cus_test_member",
				subscription: "sub_test_plan",
				invoice: paymentStatus === "paid" ? "in_test_first" : "in_test_trial",
				metadata: { orderDraftId: draftId },
				customer_details: { email: "member@example.com" },
			},
		},
	};
}

const subscriptionCreated = {
	id: "evt_subscription_created",
	type: "customer.subscription.created",
	data: { object: subscriptionObject },
};

const firstInvoicePaid = {
	id: "evt_invoice_paid",
	type: "invoice.paid",
	data: {
		object: {
			id: "in_test_first",
			subscription: "sub_test_plan",
			customer: "cus_test_member",
			status: "paid",
			amount_paid: 50000,
			amount_due: 50000,
			currency: "kes",
			attempt_count: 1,
			attempted: true,
			billing_reason: "subscription_create",
			period_start: 1_764_547_200,
			period_end: 1_767_225_600,
		},
	},
};

/** A subscription invoice's PaymentIntent carries none of the session's metadata. */
const firstPaymentSucceeded = {
	id: "evt_first_payment",
	type: "payment_intent.succeeded",
	data: {
		object: {
			id: "pi_test_first",
			amount: 50000,
			amount_received: 50000,
			currency: "kes",
			status: "succeeded",
			customer: "cus_test_member",
			metadata: {},
		},
	},
};

async function pollByDraft(ctx: PluginContext, draftId: string) {
	const request = new Request(`http://test/orders/by-draft?id=${draftId}`);
	const res = (await sandbox.routes["orders/by-draft"].handler(
		{ ...ctx, request } as unknown as RouteContext,
		ctx,
	)) as Response;
	return (await res.json()) as { status: string; order?: { orderNumber: string } };
}

async function deliverAll(ctx: PluginContext, events: unknown[]): Promise<void> {
	for (const event of events) {
		const res = await sendStripeEvent(ctx, event);
		expect(res.status).toBe(200);
	}
}

function ordersOf(getCol: (name: string) => Map<string, Record<string, unknown>>) {
	return [...getCol("orders").entries()].map(([id, data]) => ({
		...(data as unknown as Order),
		id,
	}));
}

describe("the thank-you page after a Stripe subscription checkout", () => {
	it("confirms the payment with one first-period order", async () => {
		const { ctx, getCol, draftId } = await planShop();
		expect((await pollByDraft(ctx, draftId)).status).toBe("pending");

		await deliverAll(ctx, [
			sessionCompleted("evt_session_completed", draftId),
			subscriptionCreated,
			firstInvoicePaid,
			firstPaymentSucceeded,
		]);

		// Before the fix this was "failed": no order, and the draft deleted.
		const poll = await pollByDraft(ctx, draftId);
		expect(poll.status).toBe("ready");
		const orders = ordersOf(getCol);
		expect(orders).toHaveLength(1);
		expect(poll.order?.orderNumber).toBe(orders[0]?.orderNumber);
		expect(orders[0]?.paymentStatus).toBe("paid");
		expect(orders[0]?.status).toBe("processing");

		const subs = [...getCol("subscriptions").entries()];
		expect(subs).toHaveLength(1);
		const [subId, sub] = subs[0] as [string, Subscription];
		expect(orders[0]?.subscriptionIds).toEqual([subId]);
		expect(sub.customerId).toBe(orders[0]?.customerId);
	});

	it("confirms it when the subscription and invoice events arrive first", async () => {
		const { ctx, getCol, draftId } = await planShop();

		await deliverAll(ctx, [
			subscriptionCreated,
			firstInvoicePaid,
			firstPaymentSucceeded,
			sessionCompleted("evt_session_completed", draftId),
		]);

		expect((await pollByDraft(ctx, draftId)).status).toBe("ready");
		const orders = ordersOf(getCol);
		expect(orders).toHaveLength(1);
		const subs = [...getCol("subscriptions").entries()];
		expect(subs).toHaveLength(1);
		const [subId, sub] = subs[0] as [string, Subscription];
		expect(orders[0]?.subscriptionIds).toEqual([subId]);
		// The subscription event stored "" before the customer existed.
		expect(sub.customerId).not.toBe("");
		expect(sub.customerId).toBe(orders[0]?.customerId);
	});

	it("creates no second order when Stripe retries the session event", async () => {
		const { ctx, getCol, draftId } = await planShop();

		await deliverAll(ctx, [
			sessionCompleted("evt_session_completed", draftId),
			subscriptionCreated,
			// The same event redelivered, and one under a fresh event id
			// that gets past the event dedup and must find the order.
			sessionCompleted("evt_session_completed", draftId),
			sessionCompleted("evt_session_completed_again", draftId),
			firstInvoicePaid,
		]);

		expect(ordersOf(getCol)).toHaveLength(1);
		expect((await pollByDraft(ctx, draftId)).status).toBe("ready");
		expect(ordersOf(getCol)[0]?.subscriptionIds).toHaveLength(1);
	});
});

describe("a free-trial Stripe subscription checkout", () => {
	it("creates an order for 0 and fills in the subscription's customer", async () => {
		// Nothing is paid until the trial ends. The subscription event lands
		// first, before the customer exists.
		const { ctx, getCol, draftId } = await planShop();

		await deliverAll(ctx, [
			{ ...subscriptionCreated, data: { object: { ...subscriptionObject, status: "trialing" } } },
			sessionCompleted("evt_session_completed", draftId, "no_payment_required"),
		]);

		// The thank-you page confirms it (it used to say the payment failed).
		expect((await pollByDraft(ctx, draftId)).status).toBe("ready");
		const orders = ordersOf(getCol);
		expect(orders).toHaveLength(1);
		const order = orders[0];
		expect(order?.total.amount).toBe(0);
		expect(order?.paidTotal.amount).toBe(0);
		expect(order?.discountTotal.amount).toBe(order?.subtotal.amount);
		expect(order?.status).not.toBe("on-hold");
		expect(order?.subscriptionIds).toHaveLength(1);

		const customers = [...getCol("customers").keys()];
		expect(customers).toHaveLength(1);
		const subs = [...getCol("subscriptions").values()] as unknown as Subscription[];
		expect(subs).toHaveLength(1);
		expect(subs[0]?.customerId).toBe(customers[0]);
	});

	it("creates an order for 0 when Stripe says paid with an amount of 0", async () => {
		// A trial that collected a card: Stripe sends payment_status "paid"
		// and amount_total 0, not "no_payment_required".
		const { ctx, getCol, draftId } = await planShop();
		const event = sessionCompleted("evt_session_completed", draftId);
		event.data.object.amount_total = 0;
		event.data.object.invoice = "in_test_trial";
		await deliverAll(ctx, [event, subscriptionCreated]);

		expect((await pollByDraft(ctx, draftId)).status).toBe("ready");
		const order = ordersOf(getCol)[0];
		expect(order?.total.amount).toBe(0);
		expect(order?.status).not.toBe("on-hold");
		expect(order?.paymentStatus).toBe("paid");
	});
});

describe("refunding a Stripe subscription's first order", () => {
	it("records the first invoice's PaymentIntent as the order's payment reference", async () => {
		const { ctx, getCol, draftId } = await planShop();
		await deliverAll(ctx, [
			sessionCompleted("evt_session_completed", draftId),
			subscriptionCreated,
		]);

		const order = ordersOf(getCol)[0];
		// Still found by its subscription, refunded through the PaymentIntent
		// (Stripe refuses a refund against the subscription id).
		expect(order?.stripePaymentIntentId).toBe("sub_test_plan");
		expect(order?.paymentReference).toBe("pi_test_first");
	});
});
