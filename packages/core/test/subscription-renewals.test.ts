/**
 * What a subscription renewal charges. Every period charges the items at
 * full price, their tax and the chosen shipping; a coupon discounts the
 * first payment only. On Stripe the session's lines are the renewal, and a
 * one-time coupon takes the first invoice down to the cart total.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { resetPaymentProviders } from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { ShippingMethod } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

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

const kes = (amount: number) => ({ amount, currency: "KES" });

/**
 * A Stripe hosted-checkout shop selling a KES 3,000 box, billed every
 * `intervalCount` months, with 16% flat tax.
 */
async function boxShop(settings: Record<string, unknown> = {}, intervalCount = 1) {
	const sessions: Array<Record<string, string>> = [];
	const coupons: Array<Record<string, string>> = [];
	const h = makeRouteContext(
		{
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "hosted",
			"settings:stripeSecretKey": "sk_test_x",
			"settings:storeCurrency": "KES",
			"settings:currencies": ["KES"],
			"settings:taxMode": "flat",
			"settings:flatTaxRatePercent": 16,
			...settings,
		},
		async (url, init) => {
			const form = parseForm(String(init?.body ?? ""));
			if (url.endsWith("/v1/coupons") && init?.method === "POST") {
				coupons.push(form);
				return json({
					id: `coupon_${coupons.length}`,
					object: "coupon",
					amount_off: Number(form.amount_off),
					currency: form.currency,
					duration: form.duration,
					valid: true,
				});
			}
			if (url.endsWith("/v1/checkout/sessions") && init?.method === "POST") {
				sessions.push(form);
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
					prices: { KES: { amount: 300000 } },
					manage_stock: false,
					tax_class: "standard",
					subscription_config: { interval: "month", intervalCount },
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
	const now = new Date().toISOString();
	await h.ctx.storage.coupons.put("coupon_ten", {
		code: "TEN",
		discountType: "percent_cart",
		discountValue: 10,
		status: "active",
		excludeSaleItems: false,
		usageCount: 0,
		individualUse: false,
		createdAt: now,
		updatedAt: now,
	});
	return { ...h, sessions, coupons };
}

const COURIER = {
	title: "Courier",
	type: "flat_rate",
	config: { type: "flat_rate", amount: { amount: 50000, currency: "KES" } },
};
const PICKUP = { title: "Store pickup", type: "local_pickup", config: { type: "local_pickup" } };

/** One box on the session, the method `method` creates chosen, and an address. */
async function boxCartWith(
	ctx: PluginContext,
	sessionId: string,
	method: Record<string, unknown>,
	options: { coupon?: string; intervalCount?: number } = {},
) {
	const created = await call(ctx, "admin/shipping/methods", {
		zoneId: "zone_ke",
		enabled: true,
		...method,
	});
	expect(created.status).toBe(201);
	const methodId = (created.body.method as ShippingMethod).id;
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
				unitPrice: kes(300000),
				lineSubtotal: kes(300000),
				subscriptionConfig: { interval: "month", intervalCount: options.intervalCount ?? 1 },
			},
		],
		coupons: [],
		taxLines: [],
		subtotal: kes(300000),
		discountTotal: kes(0),
		shippingTotal: kes(0),
		taxTotal: kes(0),
		total: kes(300000),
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
	expect(
		(
			await call(
				ctx,
				"cart/contact",
				{ email: "shopper@example.com", billingAddress: address, shippingAddress: address },
				sessionId,
			)
		).status,
	).toBe(200);
	if (options.coupon) {
		expect((await call(ctx, "cart/coupon", { code: options.coupon }, sessionId)).status).toBe(200);
	}
}

/** The session's line items as { name, amount, interval, intervalCount }. */
function lines(form: Record<string, string>) {
	const out: Array<{ name?: string; amount: number; interval?: string; intervalCount?: string }> =
		[];
	for (let i = 0; form[`line_items[${i}][price_data][unit_amount]`] !== undefined; i++) {
		const p = `line_items[${i}][price_data]`;
		out.push({
			name: form[`${p}[product_data][name]`],
			amount: Number(form[`${p}[unit_amount]`]),
			interval: form[`${p}[recurring][interval]`],
			intervalCount: form[`${p}[recurring][interval_count]`],
		});
	}
	return out;
}

const total = (ls: Array<{ amount: number }>) => ls.reduce((s, l) => s + l.amount, 0);

describe("Stripe subscription renewals", () => {
	it("charges tax and shipping on every period", async () => {
		const { ctx, sessions, coupons } = await boxShop();
		await boxCartWith(ctx, "sess_plain", COURIER);

		const res = await call(ctx, "checkout/create-session", {}, "sess_plain");
		expect(res.status).toBe(200);
		const ls = lines(sessions[0] ?? {});
		expect(ls).toEqual([
			{ name: "Monthly box", amount: 300000, interval: "month", intervalCount: "1" },
			{ name: "Sales tax", amount: 48000, interval: "month", intervalCount: "1" },
			{ name: "Shipping · Courier", amount: 50000, interval: "month", intervalCount: "1" },
		]);
		expect(total(ls)).toBe(398000);
		expect(coupons).toHaveLength(0);
		expect(sessions[0]?.["discounts[0][coupon]"]).toBeUndefined();
	});

	it("discounts the first payment only: the coupon takes the renewal down to the cart total", async () => {
		const { ctx, sessions, coupons } = await boxShop();
		await boxCartWith(ctx, "sess_coupon", COURIER, { coupon: "TEN" });

		const res = await call(ctx, "checkout/create-session", {}, "sess_coupon");
		expect(res.status).toBe(200);
		// The cart: 300000 − 30000 + tax 43200 + shipping 50000.
		const draftId = String(res.body.orderDraftId);
		const draft = await ctx.kv.get<{ cart: { total: { amount: number } } }>(`draft:${draftId}`);
		expect(draft?.cart.total.amount).toBe(363200);
		const ls = lines(sessions[0] ?? {});
		// Renewals: full price, full tax, shipping.
		expect(total(ls)).toBe(398000);
		expect(ls.every((l) => l.interval === "month")).toBe(true);
		// First invoice: 398000 − 34800 = 363200, the cart total.
		expect(coupons).toHaveLength(1);
		expect(coupons[0]?.amount_off).toBe("34800");
		expect(coupons[0]?.duration).toBe("once");
		expect(coupons[0]?.name).toBe("First payment discount (incl. tax)");
		expect(sessions[0]?.["discounts[0][coupon]"]).toBe("coupon_1");
	});

	it("leaves free pickup out of every period", async () => {
		const { ctx, sessions, coupons } = await boxShop();
		await boxCartWith(ctx, "sess_pickup", PICKUP);

		expect((await call(ctx, "checkout/create-session", {}, "sess_pickup")).status).toBe(200);
		const ls = lines(sessions[0] ?? {});
		expect(ls.map((l) => l.name)).toEqual(["Monthly box", "Sales tax"]);
		expect(total(ls)).toBe(348000);
		expect(ls.every((l) => l.interval === "month")).toBe(true);
		expect(coupons).toHaveLength(0);
	});

	it("taxes shipping on every period when the shop taxes shipping", async () => {
		const { ctx, sessions } = await boxShop({
			"settings:taxAppliesToShipping": true,
		});
		await boxCartWith(ctx, "sess_taxship", COURIER);

		expect((await call(ctx, "checkout/create-session", {}, "sess_taxship")).status).toBe(200);
		const ls = lines(sessions[0] ?? {});
		expect(ls.find((l) => l.name === "Sales tax")).toEqual({
			name: "Sales tax",
			amount: 56000,
			interval: "month",
			intervalCount: "1",
		});
		expect(total(ls)).toBe(406000);
	});

	it("under Stripe Tax sends no tax line, recurs shipping tax-exclusive, and the coupon is the cart discount", async () => {
		const { ctx, sessions, coupons } = await boxShop({ "settings:taxMode": "stripe_tax" });
		await boxCartWith(ctx, "sess_stripetax", COURIER, { coupon: "TEN" });

		expect((await call(ctx, "checkout/create-session", {}, "sess_stripetax")).status).toBe(200);
		const form = sessions[0] ?? {};
		const ls = lines(form);
		expect(ls.map((l) => l.name)).toEqual(["Monthly box", "Shipping · Courier"]);
		expect(ls[1]?.interval).toBe("month");
		expect(form["line_items[1][price_data][tax_behavior]"]).toBe("exclusive");
		expect(form["automatic_tax[enabled]"]).toBe("true");
		expect(coupons[0]?.amount_off).toBe("30000");
		expect(coupons[0]?.name).toBe("First payment discount");
	});

	it("recurs tax and shipping on the product's own interval", async () => {
		const { ctx, sessions } = await boxShop({}, 3);
		await boxCartWith(ctx, "sess_quarterly", COURIER, { intervalCount: 3 });

		expect((await call(ctx, "checkout/create-session", {}, "sess_quarterly")).status).toBe(200);
		const ls = lines(sessions[0] ?? {});
		expect(ls).toHaveLength(3);
		expect(ls.every((l) => l.interval === "month" && l.intervalCount === "3")).toBe(true);
	});
});
