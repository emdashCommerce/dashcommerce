/**
 * A paid Stripe subscription checkout sends `checkout.session.completed`
 * (which links the Stripe customer id to the local customer) and then
 * `customer.subscription.created`, which finds that customer by its
 * Stripe customer id. EmDash refuses a lookup on a field the collection
 * doesn't index, so `customers.stripeCustomerId` must be indexed.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { resetPaymentProviders } from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { Customer, Subscription } from "../src/types";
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
					virtual: true,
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
