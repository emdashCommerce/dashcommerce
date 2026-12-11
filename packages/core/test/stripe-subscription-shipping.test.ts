/**
 * Stripe hosted Checkout refuses `shipping_options` outside payment mode.
 * A subscription cart with a shipping method must still start checkout:
 * free shipping (pickup) is left out, and paid shipping is charged as a
 * line item that recurs with the subscription, so every period's delivery
 * is charged.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	type InitCheckoutInput,
	resetPaymentProviders,
	toCreateCheckoutSessionInput,
} from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { ShippingMethod } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

function hostedInput(overrides: Partial<InitCheckoutInput> = {}): InitCheckoutInput {
	return {
		orderDraftId: "draft_1",
		amount: 2500,
		currency: "USD",
		customer: { email: "buyer@example.com" },
		lineItems: [
			{
				name: "Monthly box",
				amount: 2000,
				currency: "usd",
				quantity: 1,
				recurring: { interval: "month", intervalCount: 1 },
			},
		],
		successUrl: "https://shop.example/thank-you/draft_1",
		cancelUrl: "https://shop.example/checkout?canceled=1",
		...overrides,
	};
}

describe("Stripe mapping for a subscription with shipping", () => {
	it("leaves free shipping out and keeps address collection", () => {
		const mapped = toCreateCheckoutSessionInput(
			hostedInput({
				mode: "subscription",
				shippingAddressCollection: { allowedCountries: ["US"] },
				shippingOptions: [{ label: "Store pickup", amount: 0, currency: "usd" }],
			}),
		);
		expect(mapped.shippingOptions).toBeUndefined();
		expect(mapped.lineItems).toHaveLength(1);
		expect(mapped.shippingAddressCollection).toEqual({ allowedCountries: ["US"] });
	});

	it("charges paid shipping as a line item that recurs with the product", () => {
		const mapped = toCreateCheckoutSessionInput(
			hostedInput({
				mode: "subscription",
				shippingOptions: [
					{
						label: "Courier",
						amount: 500,
						currency: "USD",
						metadata: { shippingMethodId: "m_courier" },
					},
				],
			}),
		);
		expect(mapped.shippingOptions).toBeUndefined();
		expect(mapped.lineItems).toHaveLength(2);
		const shipping = mapped.lineItems[1];
		expect(shipping?.name).toBe("Shipping · Courier");
		expect(shipping?.amount).toBe(500);
		expect(shipping?.currency).toBe("usd");
		expect(shipping?.quantity).toBe(1);
		expect(shipping?.recurring).toEqual({ interval: "month", intervalCount: 1 });
		expect(shipping?.metadata).toEqual({ kind: "shipping", shippingMethodId: "m_courier" });
		expect(shipping?.taxBehavior).toBeUndefined();
	});

	it("marks the shipping line tax-exclusive under Stripe Tax", () => {
		const mapped = toCreateCheckoutSessionInput(
			hostedInput({
				mode: "subscription",
				automaticTax: true,
				shippingOptions: [{ label: "Courier", amount: 500, currency: "usd" }],
			}),
		);
		expect(mapped.lineItems[1]?.taxBehavior).toBe("exclusive");
	});

	it("still sends shipping_options in payment mode", () => {
		const mapped = toCreateCheckoutSessionInput(
			hostedInput({
				mode: "payment",
				lineItems: [{ name: "Mug", amount: 2000, currency: "usd", quantity: 1 }],
				shippingOptions: [{ label: "Courier", amount: 500, currency: "usd" }],
			}),
		);
		expect(mapped.shippingOptions?.[0]?.displayName).toBe("Courier");
		expect(mapped.shippingOptions?.[0]?.amount).toBe(500);
		expect(mapped.lineItems).toHaveLength(1);
	});
});

// --- checkout/create-session against a Stripe stand-in ---

type Routes = Record<string, { handler: (r: RouteContext, c: PluginContext) => unknown }>;
const routes = sandbox.routes as unknown as Routes;

async function call(
	ctx: PluginContext,
	route: string,
	input?: unknown,
	sessionId?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
	const request = new Request(`http://test/${route}`, {
		method: input === undefined ? "GET" : "POST",
		headers: {
			"Content-Type": "application/json",
			...(sessionId ? { Cookie: `dashcommerce_sid=${sessionId}` } : {}),
		},
		...(input === undefined ? {} : { body: JSON.stringify(input) }),
	});
	const routeCtx = { ...ctx, request, input } as unknown as RouteContext;
	const handler = routes[route]?.handler;
	if (!handler) throw new Error(`No route ${route}`);
	const res = (await handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function parseForm(body: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of new URLSearchParams(body)) out[k] = v;
	return out;
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

/** A Stripe hosted-checkout shop selling one physical monthly box. */
async function boxShop() {
	const sent: Array<Record<string, string>> = [];
	const h = makeRouteContext(
		{
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "hosted",
			"settings:stripeSecretKey": "sk_test_x",
			"settings:storeCurrency": "KES",
			"settings:currencies": ["KES"],
		},
		async (url, init) => {
			if (url.endsWith("/v1/checkout/sessions") && init?.method === "POST") {
				const form = parseForm(String(init.body ?? ""));
				sent.push(form);
				// Stripe's own answer when shipping_options reach a subscription session.
				if (
					form.mode !== "payment" &&
					Object.keys(form).some((k) => k.startsWith("shipping_options"))
				) {
					return json(
						{
							error: {
								type: "invalid_request_error",
								message: "`shipping_options` can only be used in payment mode.",
							},
						},
						400,
					);
				}
				return json({
					id: "cs_test_box",
					object: "checkout.session",
					mode: form.mode,
					url: "https://checkout.stripe.com/c/cs_test_box",
				});
			}
			throw new Error(`Unexpected request: ${init?.method} ${url}`);
		},
	);
	(h.ctx as unknown as { content: unknown }).content = {
		async get(collection: string, id: string) {
			if (collection !== "products" || id !== "prod_box") return null;
			return {
				id: "prod_box",
				status: "published",
				data: {
					title: "Monthly box",
					type: "subscription",
					prices: { KES: { amount: 250000 } },
					manage_stock: false,
					subscription_config: { interval: "month", intervalCount: 1 },
				},
			};
		},
	};
	await h.ctx.storage.shipping_zones.put("zone_ke", {
		id: "zone_ke",
		name: "Kenya",
		locations: [{ country: "KE" }],
		order: 0,
		createdAt: "2026-11-01T00:00:00.000Z",
		updatedAt: "2026-11-01T00:00:00.000Z",
	});
	return { ...h, sent };
}

/** Put one monthly box on the session and choose the method `body` creates. */
async function boxCartWith(ctx: PluginContext, sessionId: string, method: Record<string, unknown>) {
	const created = await call(ctx, "admin/shipping/methods", {
		zoneId: "zone_ke",
		enabled: true,
		...method,
	});
	expect(created.status).toBe(201);
	const methodId = (created.body.method as ShippingMethod).id;
	const kes = (amount: number) => ({ amount, currency: "KES" });
	await ctx.kv.set(`cart:${sessionId}`, {
		sessionId,
		currency: "KES",
		items: [
			{
				lineId: "line_1",
				productId: "prod_box",
				quantity: 1,
				title: "Monthly box",
				isDigital: false,
				unitPrice: kes(250000),
				lineSubtotal: kes(250000),
				subscriptionConfig: { interval: "month", intervalCount: 1 },
			},
		],
		coupons: [],
		taxLines: [],
		subtotal: kes(250000),
		discountTotal: kes(0),
		shippingTotal: kes(0),
		taxTotal: kes(0),
		total: kes(250000),
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	});
	expect(
		(await call(ctx, "cart/shipping-location", { country: "KE", postalCode: "00100" }, sessionId))
			.status,
	).toBe(200);
	expect((await call(ctx, "cart/shipping-method", { methodId }, sessionId)).status).toBe(200);
	const address = {
		firstName: "Test",
		lastName: "Shopper",
		line1: "Ngong Road",
		city: "Nairobi",
		region: "Nairobi",
		postalCode: "00100",
		country: "KE",
	};
	const contact = await call(
		ctx,
		"cart/contact",
		{ email: "shopper@example.com", billingAddress: address, shippingAddress: address },
		sessionId,
	);
	expect(contact.status).toBe(200);
}

describe("checkout/create-session for a Stripe subscription with shipping", () => {
	it("starts checkout with free pickup and sends no shipping_options", async () => {
		const { ctx, sent } = await boxShop();
		await boxCartWith(ctx, "sess_pickup", {
			title: "Store pickup",
			type: "local_pickup",
			config: { type: "local_pickup" },
		});

		const session = await call(ctx, "checkout/create-session", {}, "sess_pickup");
		expect(session.status).toBe(200);
		expect(sent).toHaveLength(1);
		const form = sent[0] ?? {};
		expect(form.mode).toBe("subscription");
		expect(Object.keys(form).some((k) => k.startsWith("shipping_options"))).toBe(false);
		// Only the box itself is charged.
		expect(form["line_items[1][price_data][unit_amount]"]).toBeUndefined();
	});

	it("charges paid shipping on every period", async () => {
		const { ctx, sent } = await boxShop();
		await boxCartWith(ctx, "sess_courier", {
			title: "Courier",
			type: "flat_rate",
			config: { type: "flat_rate", amount: { amount: 30000, currency: "KES" } },
		});

		const session = await call(ctx, "checkout/create-session", {}, "sess_courier");
		expect(session.status).toBe(200);
		const form = sent[0] ?? {};
		expect(form.mode).toBe("subscription");
		expect(Object.keys(form).some((k) => k.startsWith("shipping_options"))).toBe(false);
		expect(form["line_items[0][price_data][recurring][interval]"]).toBe("month");
		expect(form["line_items[1][price_data][product_data][name]"]).toBe("Shipping · Courier");
		expect(form["line_items[1][price_data][unit_amount]"]).toBe("30000");
		expect(form["line_items[1][price_data][recurring][interval]"]).toBe("month");
		expect(form["shipping_address_collection[allowed_countries][0]"]).toBe("KE");
	});
});
