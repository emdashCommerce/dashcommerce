/**
 * Shop prices that already include tax (GST/VAT style).
 *
 * With `settings:pricesIncludeTax` on, the tax table (or flat rate) is read
 * out of the price the shopper sees instead of being added on top. The
 * shopper pays the listed prices; the order still records the real tax.
 *
 * The fixtures use an Australian shop (10% GST, AUD) only because the
 * numbers are easy to check by hand: A$19.50 of goods plus A$10.95 freight
 * is A$30.45, of which A$2.77 is tax. Nothing here depends on the country.
 */

import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import type { RouteContext } from "emdash";
import { recalculate } from "../src/cart/calculate";
import { composeOrderReceipt } from "../src/emails/receipt";
import { money, zero } from "../src/money";
import { loadOrder, loadOrderItems } from "../src/orders/create";
import { refundOrder } from "../src/orders/refund";
import {
	type InitCheckoutInput,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import sandbox, { ROUTES, toNativeRoutes, withPrecalculatedTax } from "../src/sandbox-entry";
import { type CheckoutDraftSnapshot, draftKey } from "../src/routes/checkout";
import { tableTaxLinesIncluded, tableTaxResolver } from "../src/tax/calculate";
import type { CartLineItem, CartState, Order, TaxRate } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const aud = (amount: number) => money("AUD", amount);

function gst(overrides: Partial<TaxRate> = {}): TaxRate {
	return {
		id: "au-gst",
		country: "AU",
		name: "GST",
		rate: 10,
		taxClass: "standard",
		compound: false,
		appliesToShipping: false,
		priority: 1,
		...overrides,
	};
}

// ────────────────────────────────────────────────────────────────────────────
// Pure totals: recalculate()
// ────────────────────────────────────────────────────────────────────────────

function line(id: string, quantity: number, unit: number): CartLineItem {
	return {
		lineId: `l-${id}`,
		productId: id,
		quantity,
		unitPrice: aud(unit),
		lineSubtotal: aud(unit * quantity),
		title: id,
		isDigital: false,
	};
}

function cartOf(items: CartLineItem[], extra: Partial<CartState> = {}): CartState {
	return {
		sessionId: "s",
		currency: "AUD",
		items,
		coupons: [],
		taxLines: [],
		subtotal: zero("AUD"),
		discountTotal: zero("AUD"),
		shippingTotal: zero("AUD"),
		taxTotal: zero("AUD"),
		total: zero("AUD"),
		shippingAddress: { line1: "1 Example St", city: "Sampletown", country: "AU" },
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		...extra,
	} as CartState;
}

const freight = (amount: number) => ({ id: "post", label: "Freight", amount: aud(amount) });

/** A table-mode policy over the given rates, as `readPricingPolicy` builds it. */
function tablePolicy(rates: TaxRate[], over: { included?: boolean; onShipping?: boolean } = {}) {
	return {
		taxMode: "table" as const,
		taxAppliesToShipping: over.onShipping ?? true,
		...(over.included === false ? {} : { pricesIncludeTax: true }),
		taxResolver: tableTaxResolver(rates),
	};
}

describe("recalculate with prices that include tax", () => {
	it("simple: A$19.50 plus A$10.95 freight stays A$30.45 including A$2.77", () => {
		const cart = cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) });
		const out = recalculate(cart, tablePolicy([gst()]));
		expect(out.subtotal.amount).toBe(1950);
		expect(out.shippingTotal.amount).toBe(1095);
		expect(out.taxTotal.amount).toBe(277);
		expect(out.total.amount).toBe(3045);
		expect(out.taxLines).toEqual([{ label: "GST", amount: aud(277), rate: 10 }]);
		expect(out.inclusiveTax).toEqual({ rate: 10, label: "GST", source: "store" });
	});

	it("flat mode extracts the same tax", () => {
		const cart = cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) });
		const out = recalculate(cart, {
			taxMode: "flat",
			flatTaxPercent: 10,
			taxAppliesToShipping: true,
			pricesIncludeTax: true,
		});
		expect(out.taxTotal.amount).toBe(277);
		expect(out.total.amount).toBe(3045);
	});

	it("leaves freight out of the tax when the shop does not tax shipping", () => {
		const cart = cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) });
		const out = recalculate(cart, tablePolicy([gst()], { onShipping: false }));
		expect(out.taxTotal.amount).toBe(177); // 1950 / 11
		expect(out.total.amount).toBe(3045);
	});

	it("exclusive pricing is unchanged when the setting is off", () => {
		const cart = cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) });
		const policy = tablePolicy([gst()], { included: false });
		// An exclusive resolver adds 10% of the base.
		const exclusive = {
			...policy,
			taxResolver: ({ base }: { base: ReturnType<typeof aud> }) => [
				{ label: "GST", amount: aud(Math.round(base.amount * 0.1)), rate: 10 },
			],
		};
		const out = recalculate(cart, exclusive);
		expect(out.taxTotal.amount).toBe(305); // 10% of 3045, half up
		expect(out.total.amount).toBe(3350);
		expect(out.inclusiveTax).toBeUndefined();
		const flat = recalculate(cart, {
			taxMode: "flat",
			flatTaxPercent: 10,
			taxAppliesToShipping: true,
		});
		expect(flat.total.amount).toBe(3350);
		expect(flat.inclusiveTax).toBeUndefined();
	});

	it("mixed items: several lines and quantities, tax taken from the combined total", () => {
		const cart = cartOf([line("a", 2, 1950), line("b", 1, 1295), line("c", 3, 333)], {
			shippingMethod: freight(1095),
		});
		const out = recalculate(cart, tablePolicy([gst()]));
		// 3900 + 1295 + 999 + 1095 = 7289 gross; 7289 / 11 = 662.6
		expect(out.subtotal.amount).toBe(6194);
		expect(out.total.amount).toBe(7289);
		expect(out.taxTotal.amount).toBe(663);
	});

	it("discount: tax is taken from the discounted price, and the total is items minus discount plus freight", () => {
		const cart = cartOf([line("a", 1, 1950)], {
			shippingMethod: freight(1095),
			coupons: [{ code: "TEN", discountAmount: aud(195), freeShipping: false }],
		});
		const out = recalculate(cart, tablePolicy([gst()]));
		expect(out.discountTotal.amount).toBe(195);
		expect(out.total.amount).toBe(2850); // 1950 - 195 + 1095
		expect(out.taxTotal.amount).toBe(259); // 2850 / 11 = 259.09
	});

	it("free freight and pickup: tax is only on the goods", () => {
		const free = recalculate(cartOf([line("a", 1, 1950)]), tablePolicy([gst()]));
		expect(free.shippingTotal.amount).toBe(0);
		expect(free.total.amount).toBe(1950);
		expect(free.taxTotal.amount).toBe(177);
		const pickup = recalculate(
			cartOf([line("a", 1, 1950)], {
				shippingMethod: { id: "pickup", label: "Store pickup", amount: aud(0) },
			}),
			tablePolicy([gst()]),
		);
		expect(pickup.total.amount).toBe(1950);
		expect(pickup.taxTotal.amount).toBe(177);
	});

	it("a discount that covers everything leaves no tax and no negative total", () => {
		const cart = cartOf([line("a", 1, 1950)], {
			coupons: [{ code: "ALL", discountAmount: aud(1950), freeShipping: false }],
		});
		const out = recalculate(cart, tablePolicy([gst()]));
		expect(out.total.amount).toBe(0);
		expect(out.taxTotal.amount).toBe(0);
		expect(out.taxLines).toEqual([]);
	});

	it("rounds half up on the combined taxable total, so the price never moves", () => {
		// 3 x 35c = 105c gross. 105 / 11 = 9.545: 10c in tax. (Per line it would be 3 x 3c.)
		const out = recalculate(cartOf([line("a", 3, 35)]), tablePolicy([gst()]));
		expect(out.total.amount).toBe(105);
		expect(out.taxTotal.amount).toBe(10);
		// 6c at 10%: 0.545 rounds up to 1c; 5c: 0.4545 rounds down to 0c.
		expect(recalculate(cartOf([line("a", 1, 6)]), tablePolicy([gst()])).taxTotal.amount).toBe(1);
		const five = recalculate(cartOf([line("a", 1, 5)]), tablePolicy([gst()]));
		expect(five.taxTotal.amount).toBe(0);
		// As in exclusive mode, a matched rate whose share rounds to nothing keeps a zero line.
		expect(five.taxLines).toEqual([{ label: "GST", amount: aud(0), rate: 10 }]);
		expect(five.total.amount).toBe(5);
	});

	it("tax is never larger than the price, for any rate", () => {
		for (const rate of [0.01, 5, 10, 20, 27, 99.99]) {
			for (const gross of [1, 2, 3, 99, 3045]) {
				const out = recalculate(cartOf([line("a", 1, gross)]), tablePolicy([gst({ rate })]));
				expect(out.total.amount).toBe(gross);
				expect(out.taxTotal.amount).toBeLessThanOrEqual(gross);
				expect(out.taxTotal.amount).toBeGreaterThanOrEqual(0);
			}
		}
	});

	it("a trusted quote from withPrecalculatedTax still wins over the store setting", () => {
		const cart = cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) });
		const out = recalculate(cart, {
			...tablePolicy([gst()]),
			inclusiveTax: { amount: aud(300), rate: 11, label: "Quote tax" },
		});
		expect(out.taxTotal.amount).toBe(300);
		expect(out.total.amount).toBe(3045);
		expect(out.inclusiveTax).toEqual({ rate: 11, label: "Quote tax" });
	});

	it("turning the setting off drops the store marker from a saved cart", () => {
		const cart = cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) });
		const saved = recalculate(cart, tablePolicy([gst()]));
		expect(saved.inclusiveTax?.source).toBe("store");
		const off = recalculate(saved, {
			taxMode: "flat",
			flatTaxPercent: 10,
			taxAppliesToShipping: true,
		});
		expect(off.inclusiveTax).toBeUndefined();
		expect(off.total.amount).toBe(3350);
	});

	it("keeps a trusted quote's mode on a saved cart even with the store setting on", () => {
		const cart = cartOf([line("a", 1, 1950)], {
			shippingMethod: freight(1095),
			inclusiveTax: { rate: 10, label: "VAT" },
		});
		const out = recalculate(cart, tablePolicy([gst()]));
		expect(out.inclusiveTax).toEqual({ rate: 10, label: "VAT" });
		expect(out.total.amount).toBe(3045);
	});

	it("an empty cart carries no marker", () => {
		const out = recalculate(cartOf([]), tablePolicy([gst()]));
		expect(out.inclusiveTax).toBeUndefined();
		expect(out.total.amount).toBe(0);
	});

	it("with no matching rate the shopper still pays the listed price", () => {
		const out = recalculate(
			cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) }),
			tablePolicy([]),
		);
		expect(out.total.amount).toBe(3045);
		expect(out.taxTotal.amount).toBe(0);
		expect(out.taxLines).toEqual([]);
	});
});

describe("tableTaxLinesIncluded", () => {
	it("splits two rates exactly and the lines add up to the tax in the price", () => {
		const lines = tableTaxLinesIncluded(aud(3045), [
			gst({ id: "a", name: "State", rate: 6, priority: 1 }),
			gst({ id: "b", name: "Local", rate: 4, priority: 2 }),
		]);
		expect(lines.map((l) => l.label)).toEqual(["State", "Local"]);
		const total = lines.reduce((n, l) => n + l.amount.amount, 0);
		expect(total).toBe(277); // 3045 / 11 (10% combined)
		expect(lines.map((l) => l.amount.amount)).toEqual([166, 111]);
	});

	it("handles compound rates: each is charged on the price plus the compound tax before it", () => {
		const lines = tableTaxLinesIncluded(aud(11_550), [
			gst({ id: "a", name: "Federal", rate: 5, priority: 1, compound: true }),
			gst({ id: "b", name: "Provincial", rate: 10, priority: 2, compound: true }),
		]);
		// net 10000 -> 5% = 500, then 10% of 10500 = 1050; 10000 + 500 + 1050 = 11550
		expect(lines.map((l) => l.amount.amount)).toEqual([500, 1050]);
	});

	it("is empty for no rates or a zero price", () => {
		expect(tableTaxLinesIncluded(aud(1000), [])).toEqual([]);
		expect(tableTaxLinesIncluded(aud(0), [gst()])).toEqual([]);
	});
});

// ────────────────────────────────────────────────────────────────────────────
// Through the real routes: cart -> checkout -> gateway -> order -> receipt
// ────────────────────────────────────────────────────────────────────────────

const PRODUCTS: Record<string, { price: number; virtual?: boolean }> = {
	widget: { price: 1950 },
	book: { price: 1295, virtual: true },
	pen: { price: 333 },
};

const address = {
	firstName: "Sam",
	lastName: "Sample",
	line1: "1 Example St",
	city: "Sampletown",
	region: "",
	postalCode: "2000",
	country: "AU",
};

interface ShopOptions {
	/** Stripe Elements checkout with a stubbed Stripe API (no network). */
	stripe?: boolean;
	extraCoupons?: boolean;
	include?: boolean;
	onShipping?: boolean;
	mode?: "table" | "flat";
	rates?: TaxRate[];
}

interface RouteBody {
	cart: CartState;
	orderDraftId?: string;
}

/** The order a settled checkout created; fails loudly if there is none. */
function required<T>(value: T | undefined, what: string): T {
	if (value === undefined) throw new Error(`Expected ${what}`);
	return value;
}

async function shop(opts: ShopOptions = {}) {
	const stripeCalls: number[] = [];
	const { ctx, getCol, kvStore } = makeRouteContext(
		{
			...(opts.stripe
				? {
						"settings:stripeSecretKey": "sk_test_synthetic",
						"settings:stripeWebhookSecret": "whsec_synthetic",
					}
				: {}),
			"settings:paymentProvider": "mock",
			"settings:checkoutMode": "hosted",
			"settings:mockSecretKey": "k",
			"settings:mockWebhookSecret": "test-secret",
			"settings:defaultCurrency": "AUD",
			"settings:enabledCurrencies": ["AUD"],
			"settings:taxMode": opts.mode ?? "table",
			"settings:flatTaxRatePercent": 10,
			"settings:taxAppliesToShipping": opts.onShipping ?? true,
			...(opts.include === false ? {} : { "settings:pricesIncludeTax": true }),
		},
		async (url, init) => {
			if (!String(url).includes("/v1/payment_intents")) throw new Error(`Unexpected ${url}`);
			const amount = Number(new URLSearchParams(String(init?.body)).get("amount"));
			stripeCalls.push(amount);
			return Response.json({
				id: "pi_synthetic",
				client_secret: "pi_synthetic_secret",
				status: "requires_payment_method",
				amount,
				currency: "aud",
			});
		},
	);
	const now = new Date().toISOString();
	for (const rate of opts.rates ?? [gst()]) getCol("tax_rates").set(rate.id, rate as never);
	getCol("shipping_zones").set("zone_au", {
		name: "Australia",
		locations: [{ country: "AU" }],
		order: 0,
		createdAt: now,
		updatedAt: now,
	});
	const method = (id: string, title: string, config: Record<string, unknown>) =>
		getCol("shipping_methods").set(id, {
			zoneId: "zone_au",
			type: config.type,
			title,
			order: 0,
			enabled: true,
			config,
			createdAt: now,
			updatedAt: now,
		});
	method("post", "Freight", { type: "flat_rate", amount: aud(1095) });
	method("pickup", "Store pickup", { type: "local_pickup", amount: aud(0) });
	getCol("coupons").set("c_ten", {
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

	ctx.content = {
		async get(collection: string, id: string) {
			const p = collection === "products" ? PRODUCTS[id] : undefined;
			if (!p) return null;
			return {
				id,
				status: "published",
				data: {
					title: id,
					type: "simple",
					prices: { AUD: { amount: p.price } },
					is_virtual: p.virtual === true,
					manage_stock: false,
				},
			};
		},
	} as never;

	const provider = createMockPaymentProvider({
		supportedCurrencies: ["AUD"],
		capabilities: { coupons: true },
	});
	const gateway: InitCheckoutInput[] = [];
	registerPaymentProvider({
		...provider,
		// Hosted checkout collects the address at the gateway.
		collectsCustomerDetails: true,
		parseWebhookEvent(rawBody: string) {
			const event = provider.parseWebhookEvent(rawBody);
			const raw = JSON.parse(rawBody) as { billingAddress?: unknown };
			return raw.billingAddress ? { ...event, billingAddress: raw.billingAddress } : event;
		},
		async initCheckout(credentials, checkout) {
			gateway.push(checkout);
			return provider.initCheckout(credentials, checkout);
		},
	});

	async function call(session: string, route: string, input: unknown = {}, method = "POST") {
		const routeCtx = {
			...ctx,
			input,
			request: new Request(`https://shop.example/${route}`, {
				method,
				headers: { Cookie: `dashcommerce_sid=${session}` },
			}),
		} as unknown as RouteContext;
		const res = (await sandbox.routes[route as keyof typeof sandbox.routes].handler(
			routeCtx,
			ctx,
		)) as Response;
		return { status: res.status, body: (await res.json()) as RouteBody };
	}

	/** Fill a cart the way the storefront does, return its state. */
	async function fill(
		session: string,
		items: Array<[string, number]>,
		o: { method?: string; coupon?: string } = {},
	): Promise<CartState> {
		for (const [productId, quantity] of items) {
			expect((await call(session, "cart/items", { productId, quantity })).status).toBe(200);
		}
		if (o.coupon) expect((await call(session, "cart/coupon", { code: o.coupon })).status).toBe(200);
		await call(session, "cart/contact", {
			email: "shopper@example.com",
			billingAddress: address,
			shippingAddress: address,
		});
		const physical = items.some(([id]) => !PRODUCTS[id]?.virtual);
		if (physical && o.method) {
			expect((await call(session, "cart/shipping-method", { methodId: o.method })).status).toBe(
				200,
			);
		}
		return (await call(session, "cart", {}, "GET")).body.cart;
	}

	/** Pay through the mock gateway; `paid` is what the gateway reports it took. */
	async function pay(session: string, paid?: number, billingAddress?: unknown) {
		const checkout = await call(session, "checkout/create-session", {});
		if (checkout.status !== 200)
			throw new Error(`create-session ${checkout.status}: ${JSON.stringify(checkout.body)}`);
		const draftId = required(checkout.body.orderDraftId, "a draft id");
		const draft = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(draftId));
		const init = gateway[gateway.length - 1];
		const settled = await deliverWebhook(
			ctx,
			JSON.stringify({
				id: `evt_${draftId}`,
				type: "charge.succeeded",
				orderDraftId: draftId,
				paymentReference: `pay_${draftId}`,
				amount: paid ?? init?.amount,
				currency: "AUD",
				...(billingAddress ? { billingAddress } : {}),
			}),
			{ "x-mock-signature": "signed" },
		);
		expect(settled.status).toBe(200);
		const order = [...getCol("orders").values()].at(-1) as Order | undefined;
		return { checkout, draft, init, order };
	}

	for (const code of ["A78", "B78"]) {
		getCol("coupons").set(`c_${code}`, {
			code,
			discountType: "percent_cart",
			discountValue: 78,
			status: "active",
			excludeSaleItems: false,
			usageCount: 0,
			individualUse: false,
			createdAt: now,
			updatedAt: now,
		});
	}
	return { ctx, getCol, kvStore, call, fill, pay, gateway, stripeCalls };
}

describe("simple order, cart to receipt", () => {
	it("A$19.50 plus A$10.95 is A$30.45 including A$2.77 in the cart, gateway request, order and receipt", async () => {
		const s = await shop();
		const cart = await s.fill("simple", [["widget", 1]], { method: "post" });
		expect(cart.subtotal.amount).toBe(1950);
		expect(cart.shippingTotal.amount).toBe(1095);
		expect(cart.taxTotal.amount).toBe(277);
		expect(cart.total.amount).toBe(3045);
		expect(cart.inclusiveTax).toEqual({ rate: 10, label: "GST", source: "store" });

		const { draft, init, order } = await s.pay("simple");
		// What the gateway is asked to take: the listed prices, with no tax line on top.
		expect(init?.amount).toBe(3045);
		expect(init?.lineItems.some((l) => l.metadata?.kind === "tax")).toBe(false);
		expect(init?.lineItems.reduce((n, l) => n + l.amount * l.quantity, 0)).toBe(1950);
		expect(init?.shippingOptions?.map((o) => o.amount)).toEqual([1095]);
		expect(draft?.cart.total.amount).toBe(3045);
		expect(draft?.cart.taxTotal.amount).toBe(277);

		// The order records the charge and the real tax.
		expect(order?.total.amount).toBe(3045);
		expect(order?.paidTotal.amount).toBe(3045);
		expect(order?.taxTotal.amount).toBe(277);
		expect(order?.taxLines).toEqual([{ label: "GST", amount: aud(277), rate: 10 }]);
		expect(order?.inclusiveTax).toEqual({ rate: 10, label: "GST", source: "store" });

		// The receipt shows the tax as included and the same total.
		const loaded = required(
			await loadOrder(s.ctx, required(order, "an order").id),
			"the stored order",
		);
		const receipt = composeOrderReceipt({
			order: loaded,
			items: await loadOrderItems(s.ctx, loaded.id),
			siteName: "Example Shop",
		});
		expect(receipt.text).toContain("Shipping: A$10.95");
		expect(receipt.text).toContain("GST 10% (included): A$2.77");
		expect(receipt.text).toContain("Total: A$30.45");
		expect(receipt.html).toContain("(included)");
	});

	it("checks the amount the gateway took against the listed price, not a price with tax added", async () => {
		const s = await shop();
		await s.fill("short", [["widget", 1]], { method: "post" });
		// A gateway that took the old tax-on-top total is out by the tax and the order is held.
		const { order } = await s.pay("short", 3350);
		expect(order?.total.amount).toBe(3045);
		expect(order?.paidTotal.amount).toBe(3350);
		expect(order?.status).toBe("on-hold");
	});
});

describe("pickup and free freight", () => {
	it("pickup: no freight, tax only on the goods, total is the item price", async () => {
		const s = await shop();
		const cart = await s.fill("pickup", [["widget", 1]], { method: "pickup" });
		expect(cart.shippingTotal.amount).toBe(0);
		expect(cart.total.amount).toBe(1950);
		expect(cart.taxTotal.amount).toBe(177);
		const { init, order } = await s.pay("pickup");
		expect(init?.amount).toBe(1950);
		expect(order?.taxTotal.amount).toBe(177);
		expect(order?.total.amount).toBe(1950);
	});

	it("a download needs no freight at all", async () => {
		const s = await shop();
		const cart = await s.fill("digital", [["book", 1]]);
		expect(cart.total.amount).toBe(1295);
		expect(cart.taxTotal.amount).toBe(118); // 1295 / 11 = 117.7
		const { init } = await s.pay("digital");
		expect(init?.amount).toBe(1295);
	});
});

describe("discounts", () => {
	it("a cart coupon lowers the price and the tax inside it, and the gateway takes the discounted total", async () => {
		const s = await shop();
		const cart = await s.fill("coupon", [["widget", 1]], { method: "post", coupon: "TEN" });
		expect(cart.discountTotal.amount).toBe(195);
		expect(cart.total.amount).toBe(2850);
		expect(cart.taxTotal.amount).toBe(259);
		const { init, order } = await s.pay("coupon");
		expect(init?.amount).toBe(2850);
		expect(init?.lineItems.some((l) => l.metadata?.kind === "tax")).toBe(false);
		expect(order?.couponCodes).toEqual(["TEN"]);
		expect(order?.discountTotal.amount).toBe(195);
		expect(order?.taxTotal.amount).toBe(259);
		expect(order?.total.amount).toBe(2850);
	});
});

describe("mixed items", () => {
	it("physical and digital lines with quantities share one tax calculation", async () => {
		const s = await shop();
		const cart = await s.fill(
			"mixed",
			[
				["widget", 2],
				["book", 1],
				["pen", 3],
			],
			{ method: "post" },
		);
		expect(cart.subtotal.amount).toBe(6194);
		expect(cart.total.amount).toBe(7289);
		expect(cart.taxTotal.amount).toBe(663);
		const { init, order } = await s.pay("mixed");
		expect(init?.amount).toBe(7289);
		expect(order?.taxTotal.amount).toBe(663);
	});
});

describe("the shopper sees the same price whether or not tax is known yet", () => {
	it("keeps the total when the address arrives, and with no matching rate", async () => {
		const s = await shop();
		const before = (await s.call("early", "cart/items", { productId: "widget", quantity: 1 })).body
			.cart as CartState;
		expect(before.total.amount).toBe(1950);
		expect(before.taxTotal.amount).toBe(0);
		const after = (
			await s.call("early", "cart/contact", {
				email: "shopper@example.com",
				billingAddress: address,
				shippingAddress: address,
			})
		).body.cart as CartState;
		expect(after.total.amount).toBe(1950);
		expect(after.taxTotal.amount).toBe(177);
	});
});

describe("exclusive pricing is unchanged", () => {
	it("with the setting off, tax is still added on top and sent to the gateway as its own line", async () => {
		const s = await shop({ include: false });
		const cart = await s.fill("excl", [["widget", 1]], { method: "post" });
		expect(cart.taxTotal.amount).toBe(305);
		expect(cart.total.amount).toBe(3350);
		expect(cart.inclusiveTax).toBeUndefined();
		const { init, order } = await s.pay("excl");
		expect(init?.amount).toBe(3350);
		expect(init?.lineItems.some((l) => l.metadata?.kind === "tax")).toBe(true);
		expect(order?.inclusiveTax).toBeUndefined();
		const receipt = composeOrderReceipt({
			order: required(order, "an order"),
			items: await loadOrderItems(s.ctx, required(order, "an order").id),
			siteName: "Example Shop",
		});
		expect(receipt.text).toContain("GST 10%: A$3.05");
		expect(receipt.text).not.toContain("(included)");
	});

	it("the setting is read each time: switching it on reprices a saved cart, switching it off restores it", async () => {
		const s = await shop({ include: false });
		await s.fill("toggle", [["widget", 1]], { method: "post" });
		expect(((await s.call("toggle", "cart", {}, "GET")).body.cart as CartState).total.amount).toBe(
			3350,
		);
		await s.ctx.kv.set("settings:pricesIncludeTax", true);
		const on = (await s.call("toggle", "cart", {}, "GET")).body.cart as CartState;
		expect(on.total.amount).toBe(3045);
		expect(on.inclusiveTax?.source).toBe("store");
		await s.ctx.kv.set("settings:pricesIncludeTax", false);
		const off = (await s.call("toggle", "cart", {}, "GET")).body.cart as CartState;
		expect(off.total.amount).toBe(3350);
		expect(off.inclusiveTax).toBeUndefined();
	});

	it("a trusted read keeps #142 behaviour: it is answered and saved, and a revised tax asks for one retry", async () => {
		const s = await shop({ include: false });
		await s.fill("quote", [["widget", 1]], { method: "post" });
		const quote = { amount: aud(277), rate: 10, label: "Quote tax" };
		const first = await trustedCall(s, "quote", "cart", quote);
		expect(first.status).toBe(200);
		expect(first.body.cart.taxTotal.amount).toBe(277);
		expect(first.body.cart.total.amount).toBe(3045);
		expect(first.body.cart.inclusiveTax).toEqual({ rate: 10, label: "Quote tax" });
		// Saved by the read itself, as upstream does: ordinary reads and checkout keep it.
		expect((await s.ctx.kv.get<CartState>("cart:quote"))?.inclusiveTax).toEqual({
			rate: 10,
			label: "Quote tax",
		});
		expect((await s.call("quote", "cart", {}, "GET")).body.cart.total.amount).toBe(3045);
		// A later trusted quote replaces it on the next read.
		const other = await trustedCall(s, "quote", "cart", { amount: aud(300), rate: 11, label: "Other" });
		expect(other.status).toBe(200);
		expect(other.body.cart.inclusiveTax).toEqual({ rate: 11, label: "Other" });
		expect(other.body.cart.total.amount).toBe(3045);
	});

	it("setting off: a trusted quote whose tax checkout works out differently is a 409 and one retry, as in #142", async () => {
		const s = await shop({ include: false });
		await s.fill("retry", [["widget", 1]], { method: "post" });
		// The integration acknowledged A$1.77 on A$19.50 goods + A$10.95 untaxed freight;
		// the cart's own recalculation under that quote and rate gives A$2.77.
		const quote = { amount: aud(177), rate: 10, label: "Quote tax" };
		const saved = await trustedCall(s, "retry", "cart/contact", quote, "POST", {
			email: "shopper@example.com",
			billingAddress: address,
			shippingAddress: address,
		});
		expect(saved.body.cart.taxTotal.amount).toBe(177);
		// Checkout without the wrapper recalculates from the stored rate.
		const first = await s.call("retry", "checkout/create-session", {});
		expect(first.status).toBe(409);
		expect(first.body.code).toBe("cart_totals_changed");
		expect(s.gateway).toHaveLength(0); // no gateway contact before the retry
		expect(first.body.cart.taxTotal.amount).toBe(277);
		const { init, order } = await s.pay("retry");
		expect(init?.amount).toBe(3045);
		expect(order?.total.amount).toBe(3045);
		expect(order?.taxTotal.amount).toBe(277);
	});

	it("setting off: a trusted quote with the amount checkout expects does not need a retry", async () => {
		const s = await shop({ include: false });
		await s.fill("noretry", [["widget", 1]], { method: "post" });
		await trustedCall(s, "noretry", "cart/contact", { amount: aud(277), rate: 10, label: "Quote tax" }, "POST", {
			email: "shopper@example.com",
			billingAddress: address,
			shippingAddress: address,
		});
		const { init, order } = await s.pay("noretry");
		expect(init?.amount).toBe(3045);
		expect(order?.taxTotal.amount).toBe(277);
	});
});

describe("refunds on a tax-inclusive order", () => {
	async function paidOrder() {
		const s = await shop();
		await s.fill("refund", [["widget", 1]], { method: "post" });
		const { order } = await s.pay("refund");
		return { s, order: order as Order };
	}

	it("refunds the whole price paid, no more and no less", async () => {
		const { s, order } = await paidOrder();
		expect(order.paidTotal.amount).toBe(3045);
		const refund = await refundOrder(s.ctx, {
			orderId: order.id,
			amount: aud(3045),
			idempotencyKey: "full",
		});
		expect(refund.status).toBe("succeeded");
		const after = (await loadOrder(s.ctx, order.id)) as Order;
		expect(after.refundedTotal.amount).toBe(3045);
		expect(after.status).toBe("refunded");
		// The tax recorded on the order is the sale's, whatever was refunded.
		expect(after.taxTotal.amount).toBe(277);
		expect(after.inclusiveTax?.source).toBe("store");
	});

	it("refunds in parts up to the price paid and refuses anything over it", async () => {
		const { s, order } = await paidOrder();
		await refundOrder(s.ctx, { orderId: order.id, amount: aud(1000), idempotencyKey: "p1" });
		let mid = (await loadOrder(s.ctx, order.id)) as Order;
		expect(mid.refundedTotal.amount).toBe(1000);
		expect(mid.status).not.toBe("refunded");
		await expect(
			refundOrder(s.ctx, { orderId: order.id, amount: aud(2046), idempotencyKey: "over" }),
		).rejects.toThrow(/exceeds remaining refundable 2045/);
		await refundOrder(s.ctx, { orderId: order.id, amount: aud(2045), idempotencyKey: "p2" });
		mid = (await loadOrder(s.ctx, order.id)) as Order;
		expect(mid.refundedTotal.amount).toBe(3045);
		expect(mid.status).toBe("refunded");
	});
});

// ────────────────────────────────────────────────────────────────────────────
// Integer-cent fixture: why exclusive gives A$33.50, never A$33.49
// ────────────────────────────────────────────────────────────────────────────

/** Round-half-up of n/d using integers only (n, d > 0). */
const halfUp = (n: number, d: number) => Math.floor((2 * n + d) / (2 * d));

describe("integer-cent fixture, A$19.50 + A$10.95 at 10%", () => {
	const items = 1950;
	const freight = 1095;
	const gross = items + freight; // 3045 cents

	it("exclusive: 10% of 3045 is exactly 304.5 cents, which rounds half up to 305", () => {
		expect((gross * 10) / 100).toBe(304.5); // an exact half cent, not float noise
		expect(halfUp(gross * 10, 100)).toBe(305);
		const out = recalculate(cartOf([line("a", 1, items)], { shippingMethod: freightMethod() }), {
			taxMode: "flat",
			flatTaxPercent: 10,
			taxAppliesToShipping: true,
		});
		expect(out.taxTotal.amount).toBe(305);
		expect(out.total.amount).toBe(3350); // A$33.50
		// A$33.49 would need 304 (round half down or truncate); core rounds half up.
		expect(gross + 304).toBe(3349);
		expect(out.total.amount).not.toBe(3349);
	});

	it("inclusive: 3045 * 10 / 110 = 276.8181... so 277 cents, and the price stays A$30.45", () => {
		expect(halfUp(gross * 10, 110)).toBe(277);
		const out = recalculate(
			cartOf([line("a", 1, items)], { shippingMethod: freightMethod() }),
			tablePolicy([gst()]),
		);
		expect(out.taxTotal.amount).toBe(277);
		expect(out.total.amount).toBe(3045);
		expect(out.total.amount - out.taxTotal.amount).toBe(2768); // net A$27.68
	});

	it("per component rounding would agree here (177 + 100 = 277), so the headline cannot hide a rounding split", () => {
		expect(halfUp(items * 10, 110) + halfUp(freight * 10, 110)).toBe(277);
	});
});

function freightMethod(amount = 1095) {
	return { id: "post", label: "Freight", amount: aud(amount) };
}

// ────────────────────────────────────────────────────────────────────────────
// Boundary cents: every price from 0 to 6000 cents against exact integer maths
// ────────────────────────────────────────────────────────────────────────────

describe("boundary cents", () => {
	const ratesBp = [100, 500, 725, 1000, 1500, 2000, 2750];
	it("inclusive tax equals exact integer half-up of gross * r / (100 + r) for every price", () => {
		for (const bp of ratesBp) {
			const rate = bp / 100;
			for (let gross = 0; gross <= 6000; gross++) {
				const expected = halfUp(gross * bp, 10_000 + bp);
				const out = recalculate(
					cartOf(gross > 0 ? [line("a", 1, gross)] : []),
					tablePolicy([gst({ rate })], { onShipping: false }),
				);
				if (out.taxTotal.amount !== expected || out.total.amount !== gross) {
					throw new Error(
						`rate ${rate}% gross ${gross}: tax ${out.taxTotal.amount} total ${out.total.amount}, expected tax ${expected}`,
					);
				}
				const flat = recalculate(cartOf(gross > 0 ? [line("a", 1, gross)] : []), {
					taxMode: "flat",
					flatTaxPercent: rate,
					pricesIncludeTax: true,
				});
				if (flat.taxTotal.amount !== expected) {
					throw new Error(`flat ${rate}% gross ${gross}: ${flat.taxTotal.amount} != ${expected}`);
				}
			}
		}
	});

	it("exact halves round up: 3 cents at 20% is 0.5 cents tax, so 1 cent", () => {
		expect(halfUp(3 * 2000, 12_000)).toBe(1);
		const out = recalculate(cartOf([line("a", 1, 3)]), tablePolicy([gst({ rate: 20 })]));
		expect(out.taxTotal.amount).toBe(1);
		expect(out.total.amount).toBe(3);
	});

	it("two table rates: lines always add up to the tax in the price, at every cent", () => {
		const rates = [
			gst({ id: "a", name: "A", rate: 6 }),
			gst({ id: "b", name: "B", rate: 4, priority: 2 }),
		];
		for (let gross = 1; gross <= 6000; gross++) {
			const lines = tableTaxLinesIncluded(aud(gross), rates);
			const sumLines = lines.reduce((n, l) => n + l.amount.amount, 0);
			if (sumLines !== halfUp(gross * 10, 110)) {
				throw new Error(`gross ${gross}: lines ${sumLines} != ${halfUp(gross * 10, 110)}`);
			}
		}
	});
});

// ────────────────────────────────────────────────────────────────────────────
// Stale carts, toggling the setting, and concurrent recalculation
// ────────────────────────────────────────────────────────────────────────────

describe("stale carts and concurrent recalculation", () => {
	/** A cart the way it is stored: totals self-consistent for its own mode. */
	function consistent(cart: CartState): void {
		const before = cart.subtotal.amount - cart.discountTotal.amount + cart.shippingTotal.amount;
		if (cart.inclusiveTax) {
			expect(cart.total.amount).toBe(before);
		} else {
			expect(cart.total.amount).toBe(before + cart.taxTotal.amount);
		}
		expect(cart.taxLines.reduce((n, l) => n + l.amount.amount, 0)).toBe(cart.taxTotal.amount);
	}

	it("a stale exclusive cart saved before the setting was turned on is repriced, not trusted", async () => {
		const s = await shop({ include: false });
		await s.fill("stale", [["widget", 1]], { method: "post" });
		const saved = await s.ctx.kv.get<CartState>("cart:stale");
		expect(saved?.total.amount).toBe(3350);
		await s.ctx.kv.set("settings:pricesIncludeTax", true);
		// Checkout sees the saved 3350 cart, notices the totals changed, and asks the shopper to review.
		const checkout = await s.call("stale", "checkout/create-session", {});
		expect(checkout.status).toBe(409);
		expect(checkout.body.code).toBe("cart_totals_changed");
		expect((checkout.body.cart as CartState).total.amount).toBe(3045);
		// Nothing was sent to the gateway for the stale total.
		expect(s.gateway).toHaveLength(0);
		const retry = await s.pay("stale");
		expect(retry.init?.amount).toBe(3045);
	});

	it("a stale inclusive cart saved before the setting was turned off is repriced to exclusive", async () => {
		const s = await shop({ include: true });
		await s.fill("stale2", [["widget", 1]], { method: "post" });
		expect((await s.ctx.kv.get<CartState>("cart:stale2"))?.inclusiveTax?.source).toBe("store");
		await s.ctx.kv.set("settings:pricesIncludeTax", false);
		const checkout = await s.call("stale2", "checkout/create-session", {});
		expect(checkout.status).toBe(409);
		expect((checkout.body.cart as CartState).total.amount).toBe(3350);
		expect((checkout.body.cart as CartState).inclusiveTax).toBeUndefined();
		expect(s.gateway).toHaveLength(0);
	});

	it("many concurrent reads and edits while the setting flips: every response is internally consistent and the cart settles on the current setting", async () => {
		const s = await shop({ include: true });
		await s.fill("race", [["widget", 1]], { method: "post" });
		const responses: CartState[] = [];
		const work: Array<Promise<unknown>> = [];
		for (let i = 0; i < 40; i++) {
			work.push(
				(async () => {
					await s.ctx.kv.set("settings:pricesIncludeTax", i % 2 === 0);
					const read = await s.call("race", "cart", {}, "GET");
					responses.push(read.body.cart);
					const edit = await s.call("race", "cart/contact", {
						email: `shopper${i}@example.com`,
						billingAddress: address,
						shippingAddress: address,
					});
					responses.push(edit.body.cart);
				})(),
			);
		}
		await Promise.all(work);
		expect(responses).toHaveLength(80);
		for (const cart of responses) {
			consistent(cart);
			// Only the two valid answers ever appear.
			expect([3045, 3350]).toContain(cart.total.amount);
			expect(cart.total.amount === 3045).toBe(cart.inclusiveTax?.source === "store");
		}
		// Once the flipping stops, the next read follows the setting as it now stands.
		await s.ctx.kv.set("settings:pricesIncludeTax", true);
		expect(((await s.call("race", "cart", {}, "GET")).body.cart as CartState).total.amount).toBe(
			3045,
		);
		await s.ctx.kv.set("settings:pricesIncludeTax", false);
		const final = (await s.call("race", "cart", {}, "GET")).body.cart as CartState;
		expect(final.total.amount).toBe(3350);
		expect(final.inclusiveTax).toBeUndefined();
	});

	it("a saved cart carrying a trusted quote keeps it through every toggle of the store setting", async () => {
		const s = await shop({ include: false });
		await s.fill("trusted", [["widget", 1]], { method: "post" });
		const cartRoute = required(toNativeRoutes(ROUTES).cart, "the cart route");
		const read = async () => {
			const context = {
				...s.ctx,
				input: {},
				request: new Request("https://shop.example/cart", {
					method: "GET",
					headers: { Cookie: "dashcommerce_sid=trusted" },
				}),
			} as unknown as RouteContext;
			return (await cartRoute.handler(context)) as Response;
		};
		// The integration establishes the quote on a call that saves the cart...
		const quoted = (
			await trustedCall(
				s,
				"trusted",
				"cart/contact",
				{ amount: aud(277), rate: 10, label: "Quote tax" },
				"POST",
				{ email: "shopper@example.com", billingAddress: address, shippingAddress: address },
			)
		).body;
		expect(quoted.cart.total.amount).toBe(3045);
		expect(quoted.cart.inclusiveTax).toEqual({ rate: 10, label: "Quote tax" });
		// ...and later ordinary reads keep it whatever the store setting says.
		for (const setting of [true, false, true, false]) {
			await s.ctx.kv.set("settings:pricesIncludeTax", setting);
			const cart = ((await (await read()).json()) as RouteBody).cart;
			expect(cart.inclusiveTax).toEqual({ rate: 10, label: "Quote tax" });
			expect(cart.total.amount).toBe(3045);
			expect(cart.taxTotal.amount).toBe(277);
		}
	});
});

describe("mixed items with taxable freight", () => {
	it("physical and digital lines plus taxable freight share one extraction, and untaxed freight is left out", async () => {
		for (const [onShipping, tax] of [
			[true, 663], // 7289 / 11
			[false, 563], // 6194 / 11 = 563.09
		] as const) {
			resetPaymentProviders();
			const s = await shop({ onShipping });
			const cart = await s.fill(
				"mixedfreight",
				[
					["widget", 2],
					["book", 1],
					["pen", 3],
				],
				{ method: "post" },
			);
			expect(cart.shippingTotal.amount).toBe(1095);
			expect(cart.total.amount).toBe(7289);
			expect(cart.taxTotal.amount).toBe(tax);
			const { init, order } = await s.pay("mixedfreight");
			expect(init?.amount).toBe(7289);
			expect(order?.taxTotal.amount).toBe(tax);
		}
	});
});

// ────────────────────────────────────────────────────────────────────────────
// v2: review blockers
// ────────────────────────────────────────────────────────────────────────────

/** Call a native route as a trusted integration that supplies a tax quote. */
async function trustedCall(
	s: Awaited<ReturnType<typeof shop>>,
	session: string,
	route: string,
	quote: { amount: ReturnType<typeof aud>; rate: number; label?: string },
	method = "GET",
	input: unknown = {},
) {
	const handler = required(toNativeRoutes(ROUTES)[route], `the ${route} route`);
	const context = {
		...s.ctx,
		input,
		request: new Request(`https://shop.example/${route}`, {
			method,
			headers: { Cookie: `dashcommerce_sid=${session}` },
		}),
	} as unknown as RouteContext;
	const res = (await handler.handler(withPrecalculatedTax(context, quote))) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> & RouteBody };
}

async function settle(s: Awaited<ReturnType<typeof shop>>, draftId: string, amount: number) {
	const res = await deliverWebhook(
		s.ctx,
		JSON.stringify({
			id: `evt_${draftId}`,
			type: "charge.succeeded",
			orderDraftId: draftId,
			paymentReference: `pay_${draftId}`,
			amount,
			currency: "AUD",
		}),
		{ "x-mock-signature": "signed" },
	);
	expect(res.status).toBe(200);
	return [...s.getCol("orders").values()].at(-1) as Order;
}

describe("v2: a store cart becomes a trusted quote", () => {
	it("a trusted read with the same label and tax replaces the store marker, so switching the setting off still settles at the quote", async () => {
		const s = await shop();
		const stored = await s.fill("own1", [["widget", 1]], { method: "post" });
		expect(stored.inclusiveTax?.source).toBe("store");
		const read = await trustedCall(
			s,
			"own1",
			"cart/contact",
			{ amount: aud(277), rate: 10, label: "GST" },
			"POST",
			{ email: "shopper@example.com", billingAddress: address, shippingAddress: address },
		);
		expect(read.body.cart.inclusiveTax).toEqual({ rate: 10, label: "GST" });
		// The saved cart now belongs to the integration, not to the shop setting.
		expect((await s.ctx.kv.get<CartState>("cart:own1"))?.inclusiveTax?.source).toBeUndefined();
		await s.ctx.kv.set("settings:pricesIncludeTax", false);
		const { init, order } = await s.pay("own1");
		expect(init?.amount).toBe(3045);
		expect(order?.total.amount).toBe(3045);
		expect(order?.taxTotal.amount).toBe(277);
		expect(order?.inclusiveTax?.source).toBeUndefined();
	});

	it("a fresh trusted quote posted straight to checkout is honoured and settles", async () => {
		const s = await shop();
		await s.fill("own2", [["widget", 1]], { method: "post" });
		const started = await trustedCall(
			s,
			"own2",
			"checkout/create-session",
			{ amount: aud(300), rate: 11, label: "Quote tax" },
			"POST",
		);
		expect(started.status).toBe(200);
		expect(s.gateway.at(-1)?.amount).toBe(3045);
		const order = await settle(s, started.body.orderDraftId as string, 3045);
		expect(order.taxTotal.amount).toBe(300);
		expect(order.total.amount).toBe(3045);
		expect(order.inclusiveTax).toEqual({ rate: 11, label: "Quote tax" });
	});
});

describe("v2: a stale store cart meets Stripe Tax", () => {
	it("refuses with the setting still on, and with it off, and never calls the gateway", async () => {
		const s = await shop({ rates: [] });
		await s.fill("stripe1", [["widget", 1]], { method: "post" });
		expect((await s.ctx.kv.get<CartState>("cart:stripe1"))?.inclusiveTax?.source).toBe("store");
		await s.ctx.kv.set("settings:taxMode", "stripe_tax");
		const on = await s.call("stripe1", "checkout/create-session", {});
		expect(on.status).toBe(409);
		expect(on.body.code).toBe("prices_include_tax_unsupported");
		await s.ctx.kv.set("settings:pricesIncludeTax", false);
		const off = await s.call("stripe1", "checkout/create-session", {});
		expect(off.status).toBe(409);
		expect(off.body.code).toBe("stripe_tax_requires_stripe");
		expect(s.gateway).toHaveLength(0);
	});
});

describe("v2: the billing address arrives only at payment", () => {
	it("a digital order priced before any address gets its tax from the address the gateway returns", async () => {
		const s = await shop();
		expect((await s.call("late", "cart/items", { productId: "book", quantity: 1 })).status).toBe(
			200,
		);
		const draft = await s.call("late", "checkout/create-session", {
			customerEmail: "a@example.com",
		});
		expect(draft.status).toBe(200);
		expect(s.gateway.at(-1)?.amount).toBe(1295);
		const order = await settle2(s, draft.body.orderDraftId as string, 1295, address);
		expect(order.total.amount).toBe(1295);
		expect(order.paidTotal.amount).toBe(1295);
		expect(order.taxTotal.amount).toBe(118);
		expect(order.taxLines).toEqual([{ label: "GST", amount: aud(118), rate: 10 }]);
		const receipt = composeOrderReceipt({
			order,
			items: await loadOrderItems(s.ctx, order.id),
			siteName: "Example Shop",
		});
		expect(receipt.text).toContain("GST 10% (included): A$1.18");
	});
});

async function settle2(
	s: Awaited<ReturnType<typeof shop>>,
	draftId: string,
	amount: number,
	billingAddress: unknown,
) {
	const res = await deliverWebhook(
		s.ctx,
		JSON.stringify({
			id: `evt_${draftId}`,
			type: "charge.succeeded",
			orderDraftId: draftId,
			paymentReference: `pay_${draftId}`,
			amount,
			currency: "AUD",
			billingAddress,
		}),
		{ "x-mock-signature": "signed" },
	);
	expect(res.status).toBe(200);
	return [...s.getCol("orders").values()].at(-1) as Order;
}

describe("v2: item and freight tax bases", () => {
	const goodsOnly = gst({
		id: "g5",
		name: "Goods 5",
		rate: 5,
		priority: 1,
		appliesToShipping: false,
	});
	const both = gst({ id: "b10", name: "Both 10", rate: 10, priority: 2, appliesToShipping: true });
	const cart = () => cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) });

	it("each rate's own freight flag decides its base: 85 and 269 cents", () => {
		const out = recalculate(cart(), tablePolicy([goodsOnly, both], { onShipping: false }));
		expect(out.taxLines.map((l) => [l.label, l.amount.amount])).toEqual([
			["Goods 5", 85],
			["Both 10", 269],
		]);
		expect(out.taxTotal.amount).toBe(354);
		expect(out.total.amount).toBe(3045);
	});

	it("the shop-wide freight setting taxes freight under every rate: 132 and 265 cents", () => {
		const out = recalculate(cart(), tablePolicy([goodsOnly, both], { onShipping: true }));
		expect(out.taxLines.map((l) => l.amount.amount)).toEqual([132, 265]);
	});

	it("settles with the same lines on the order", async () => {
		const s = await shop({ rates: [goodsOnly, both], onShipping: false });
		const filled = await s.fill("bases", [["widget", 1]], { method: "post" });
		expect(filled.taxLines.map((l) => l.amount.amount)).toEqual([85, 269]);
		const { order } = await s.pay("bases");
		expect(order?.taxLines.map((l) => l.amount.amount)).toEqual([85, 269]);
		expect(order?.total.amount).toBe(3045);
	});
});

describe("v2: exact rounding", () => {
	const flat = (pct: number, gross: number) =>
		recalculate(cartOf([line("a", 1, gross)]), {
			taxMode: "flat",
			flatTaxPercent: pct,
			pricesIncludeTax: true,
		}).taxTotal.amount;
	const table = (pct: number, gross: number) =>
		recalculate(cartOf([line("a", 1, gross)]), tablePolicy([gst({ rate: pct })])).taxTotal.amount;

	it("64 cents at 2.4%: tax is exactly 1.5 cents, so 2, in flat and table mode alike", () => {
		expect(halfUp(64 * 24, 1024)).toBe(2);
		expect(flat(2.4, 64)).toBe(2);
		expect(table(2.4, 64)).toBe(2);
	});

	it("just below the half stays below it: 2.399999999% gives 1", () => {
		expect(flat(2.399999999, 64)).toBe(1);
		expect(table(2.399999999, 64)).toBe(1);
	});

	it("equal remainders give the spare cent to the earlier rate: 1% then 7% on 180 cents", () => {
		const lines = tableTaxLinesIncluded(aud(180), [
			gst({ id: "a", name: "A", rate: 1, priority: 1 }),
			gst({ id: "b", name: "B", rate: 7, priority: 2 }),
		]);
		expect(lines.map((l) => l.amount.amount)).toEqual([2, 11]);
	});

	it("the recorded rate is the matched rates added together, even if one share rounds to zero", () => {
		const out = recalculate(
			cartOf([line("a", 1, 10)]),
			tablePolicy([
				gst({ id: "a", name: "A", rate: 5, priority: 1 }),
				gst({ id: "b", name: "B", rate: 7, priority: 2 }),
			]),
		);
		expect(out.inclusiveTax?.rate).toBe(12);
	});

	it("pins the existing meaning of compound: it compounds on earlier compound taxes only", () => {
		const lines = tableTaxLinesIncluded(aud(11_550), [
			gst({ id: "a", name: "Plain 10", rate: 10, priority: 1 }),
			gst({ id: "b", name: "Compound 5", rate: 5, priority: 2, compound: true }),
		]);
		expect(lines.map((l) => l.amount.amount)).toEqual([1005, 502]);
	});
});

describe("v2: display and admin", () => {
	it("a zero-decimal currency shows its whole amount in the cart, checkout and order summary", async () => {
		const { formatMoney: cartFormat } = await import("../src/astro/islands/CartPageIsland");
		const { formatMoney: checkoutFormat } = await import(
			"../src/astro/islands/CheckoutSidebarIsland"
		);
		const { formatMoney: orderFormat } = await import("../src/astro/islands/OrderSummaryIsland");
		for (const f of [cartFormat, checkoutFormat, orderFormat]) {
			expect(f({ currency: "JPY", amount: 1100 })).toBe("¥1,100");
			expect(f({ currency: "AUD", amount: 3045 })).toBe("A$30.45");
		}
	});

	it("a delayed failed save of one field does not undo a later successful save of another", async () => {
		const { rollbackSetting } = await import("../src/admin/pages/TaxPage");
		const start = {
			taxMode: "table" as const,
			flatTaxRatePercent: 0,
			taxAppliesToShipping: false,
			pricesIncludeTax: false,
		};
		// Freight toggle saved first, inclusive toggle second; both shown on straight away.
		const both = { ...start, taxAppliesToShipping: true, pricesIncludeTax: true };
		// The inclusive save succeeds; the older freight save then fails and rolls back alone.
		const after = rollbackSetting(both, "taxAppliesToShipping", true, false);
		expect(after).toEqual({ ...start, pricesIncludeTax: true });
		// A rollback never overwrites a value a later save has since set.
		expect(
			rollbackSetting(
				{ ...start, taxAppliesToShipping: false },
				"taxAppliesToShipping",
				true,
				false,
			),
		).toEqual(start);
		expect(rollbackSetting(both, "taxAppliesToShipping", false, true)).toEqual(both);
	});
});

// ────────────────────────────────────────────────────────────────────────────
// v3: lost updates, real mixed-mode interleaving, exact ties, identical quotes
// ────────────────────────────────────────────────────────────────────────────

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("v3: trusted quotes and store pricing share one cart", () => {
	it("a read after the setting changes saves the repriced cart, as upstream does for any policy change, and settles consistently", async () => {
		const s = await shop({ include: false });
		await s.fill("lost", [["widget", 1]], { method: "post" });
		expect((await s.ctx.kv.get<CartState>("cart:lost"))?.total.amount).toBe(3350);
		await s.ctx.kv.set("settings:pricesIncludeTax", true);
		const read = await s.call("lost", "cart", {}, "GET");
		expect(read.body.cart.total.amount).toBe(3045);
		const stored = await s.ctx.kv.get<CartState>("cart:lost");
		expect(stored?.total.amount).toBe(3045);
		expect(stored?.inclusiveTax?.source).toBe("store");
		await s.call("lost", "cart/items", { productId: "book", quantity: 1 });
		const { init, order } = await s.pay("lost");
		expect(init?.amount).toBe(1950 + 1295 + 1095);
		expect(order?.total.amount).toBe(4340);
	});

	it("a trusted quote that equals the store's own in amount still takes over the cart, even in the same millisecond", async () => {
		const s = await shop();
		setSystemTime(new Date("2026-12-15T01:00:00.000Z"));
		try {
			await s.fill("same", [["widget", 1]], { method: "post" });
			expect((await s.ctx.kv.get<CartState>("cart:same"))?.inclusiveTax?.source).toBe("store");
			const read = await trustedCall(s, "same", "cart", { amount: aud(277), rate: 10, label: "GST" });
			expect(read.status).toBe(200);
			const kept = await s.ctx.kv.get<CartState>("cart:same");
			expect(kept?.inclusiveTax).toEqual({ rate: 10, label: "GST" });
			// A later ordinary read and an edit keep the trusted marker, not the store's.
			await s.call("same", "cart", {}, "GET");
			await s.call("same", "cart/items", { productId: "book", quantity: 1 });
			expect((await s.ctx.kv.get<CartState>("cart:same"))?.inclusiveTax?.source).toBeUndefined();
			// A different quote afterwards replaces it, also in the same millisecond.
			const next = await trustedCall(s, "same", "cart", { amount: aud(321), rate: 8, label: "Eight" });
			expect(next.body.cart.inclusiveTax).toEqual({ rate: 8, label: "Eight" });
			expect((await s.ctx.kv.get<CartState>("cart:same"))?.inclusiveTax).toEqual({
				rate: 8,
				label: "Eight",
			});
		} finally {
			setSystemTime();
		}
	});

	it("a replacement cart does not inherit an earlier cart's trusted quote", async () => {
		const s = await shop({ include: false });
		await s.fill("repl", [["widget", 1]], { method: "post" });
		await trustedCall(s, "repl", "cart", { amount: aud(277), rate: 10, label: "GST" });
		await s.call("repl", "cart/clear", {});
		await s.fill("repl", [["widget", 1]], { method: "post" });
		expect((await s.call("repl", "cart", {}, "GET")).body.cart.total.amount).toBe(3350);
	});

	it("an edit that lands before the trusted read does not stop it being answered or saved", async () => {
		const s = await shop();
		await s.fill("lost3", [["widget", 1]], { method: "post" });
		await s.call("lost3", "cart/items", { productId: "book", quantity: 1 });
		const read = await trustedCall(s, "lost3", "cart", { amount: aud(395), rate: 10, label: "GST" });
		expect(read.status).toBe(200);
		expect(read.body.cart.total.amount).toBe(4340);
		await s.ctx.kv.set("settings:pricesIncludeTax", false);
		const { init } = await s.pay("lost3");
		expect(init?.amount).toBe(4340); // the trusted quote stays with the cart, as in #142
	});
});

describe("v3: interleaving that really reaches both pricing modes", () => {
	it("reads and edits while the setting flips: both modes occur, every cart is consistent, and storage ends consistent", async () => {
		const s = await shop({ include: true });
		await s.fill("mix", [["widget", 1]], { method: "post" });
		const seen: CartState[] = [];
		// One read in each mode first, so both modes are certain to occur whatever the timing.
		for (const on of [true, false]) {
			await s.ctx.kv.set("settings:pricesIncludeTax", on);
			seen.push((await s.call("mix", "cart", {}, "GET")).body.cart);
		}
		await Promise.all(
			Array.from({ length: 40 }, (_, i) =>
				(async () => {
					await tick(i % 5);
					await s.ctx.kv.set("settings:pricesIncludeTax", i % 2 === 0);
					await tick(0);
					seen.push((await s.call("mix", "cart", {}, "GET")).body.cart);
					seen.push(
						(
							await s.call("mix", "cart/contact", {
								email: `shopper${i}@example.com`,
								billingAddress: address,
								shippingAddress: address,
							})
						).body.cart,
					);
				})(),
			),
		);
		const inclusive = seen.filter((c) => c.inclusiveTax?.source === "store");
		const exclusive = seen.filter((c) => !c.inclusiveTax);
		expect(inclusive.length).toBeGreaterThan(0);
		expect(exclusive.length).toBeGreaterThan(0);
		expect(inclusive.length + exclusive.length).toBe(82);
		for (const c of inclusive) expect([c.total.amount, c.taxTotal.amount]).toEqual([3045, 277]);
		for (const c of exclusive) expect([c.total.amount, c.taxTotal.amount]).toEqual([3350, 305]);
		const stored = await s.ctx.kv.get<CartState>("cart:mix");
		expect(stored?.items).toHaveLength(1);
		const storedInclusive = stored?.inclusiveTax?.source === "store";
		expect(stored?.total.amount).toBe(storedInclusive ? 3045 : 3350);
	});
});

describe("v3: exact allocation on ties, against an independent integer reference", () => {
	/** Two plain rates in basis points; returns cents per rate by largest remainder, ties to the earlier. */
	function reference(gross: number, bps: [number, number]): [number, number] {
		const d = 10_000 + bps[0] + bps[1];
		const num = bps.map((bp) => gross * bp);
		const total = Math.floor((2 * (num[0] as number) + 2 * (num[1] as number) + d) / (2 * d));
		const floors = num.map((n) => Math.floor(n / d));
		const rest = num.map((n) => n % d);
		const out = [...floors];
		let spare = total - floors.reduce((a, b) => a + b, 0);
		const order = [0, 1].sort((a, b) => (rest[b] as number) - (rest[a] as number) || a - b);
		for (const i of order) {
			if (spare <= 0) break;
			out[i] = (out[i] as number) + 1;
			spare--;
		}
		return [out[0] as number, out[1] as number];
	}

	it("every price from 1 to 4000 cents, for rate pairs that include equal rates and exact ties", () => {
		const pairs: Array<[number, number]> = [
			[100, 700],
			[600, 400],
			[500, 500],
			[250, 750],
			[1000, 1000],
			[1, 1],
		];
		for (const bps of pairs) {
			const rates = [
				gst({ id: "a", name: "A", rate: bps[0] / 100, priority: 1 }),
				gst({ id: "b", name: "B", rate: bps[1] / 100, priority: 2 }),
			];
			for (let gross = 1; gross <= 4000; gross++) {
				const got = tableTaxLinesIncluded(aud(gross), rates).map((l) => l.amount.amount);
				const want = reference(gross, bps);
				if (got[0] !== want[0] || got[1] !== want[1]) {
					throw new Error(`rates ${bps} gross ${gross}: got ${got}, want ${want}`);
				}
			}
		}
	});

	it("64 cents at 2.4%: exact 1.5 cents rounds half up to 2 on both sides of the boundary", () => {
		expect(halfUp(64 * 24, 1024)).toBe(2);
		const policy = (pct: number) => tablePolicy([gst({ rate: pct })]);
		const gross = (pct: number) =>
			recalculate(cartOf([line("a", 1, 64)]), policy(pct)).taxTotal.amount;
		expect(gross(2.4)).toBe(2);
		expect(gross(2.399999999)).toBe(1);
		expect(gross(2.400000001)).toBe(2);
	});
});

describe("v3: a trusted quote is kept as trusted even when its numbers equal the store's", () => {
	it("same rate, label and tax amount: the result carries no store marker, and survives the setting being switched", () => {
		const cart = cartOf([line("a", 1, 1950)], { shippingMethod: freight(1095) });
		const storeCart = recalculate(cart, tablePolicy([gst()]));
		expect(storeCart.inclusiveTax).toEqual({ rate: 10, label: "GST", source: "store" });
		const trusted = recalculate(storeCart, {
			...tablePolicy([gst()]),
			inclusiveTax: { amount: aud(277), rate: 10, label: "GST" },
		});
		expect(trusted.inclusiveTax).toEqual({ rate: 10, label: "GST" });
		expect(trusted.inclusiveTax?.source).toBeUndefined();
		// Setting off afterwards: the saved trusted marker keeps the price at the quote.
		const later = recalculate(trusted, {
			taxMode: "flat",
			flatTaxPercent: 10,
			taxAppliesToShipping: true,
		});
		expect(later.total.amount).toBe(3045);
		expect(later.taxTotal.amount).toBe(277);
	});
});

// ────────────────────────────────────────────────────────────────────────────
// v4: frozen checkout policy, drift, address changes, stacked discounts, embedded
// ────────────────────────────────────────────────────────────────────────────

const nz = { ...address, country: "NZ", postalCode: "6011" };
const au = address;
const nzGst = (over: Partial<TaxRate> = {}) =>
	gst({ id: "nz-gst", country: "NZ", name: "NZ GST", rate: 15, ...over });

/** Start hosted checkout for a download with the given address on the cart (or none). */
async function startDigital(
	s: Awaited<ReturnType<typeof shop>>,
	session: string,
	cartAddress?: typeof au,
) {
	expect((await s.call(session, "cart/items", { productId: "book", quantity: 1 })).status).toBe(
		200,
	);
	if (cartAddress) {
		await s.call(session, "cart/contact", {
			email: "a@example.com",
			billingAddress: cartAddress,
			shippingAddress: cartAddress,
		});
	}
	const started = await s.call(session, "checkout/create-session", {
		customerEmail: "a@example.com",
	});
	expect(started.status).toBe(200);
	return started.body.orderDraftId as string;
}

describe("v4: tax follows the final address, under the policy frozen at checkout", () => {
	it("AU to NZ: the shopper started with an Australian address, the gateway returns New Zealand; same charge, tax from the NZ rate", async () => {
		const s = await shop({ rates: [gst(), nzGst()] });
		const draft = await startDigital(s, "au-nz", au);
		const stored = await s.ctx.kv.get<CheckoutDraftSnapshot>(draftKey(draft));
		expect(stored?.cart.taxTotal.amount).toBe(118); // AU quote at checkout
		const order = await settle2(s, draft, 1295, nz);
		expect(order.total.amount).toBe(1295);
		expect(order.paidTotal.amount).toBe(1295);
		expect(order.taxLines).toEqual([{ label: "NZ GST", amount: aud(169), rate: 15 }]); // 1295 * 15 / 115
	});

	it("AU to NZ with no NZ rate: resolved zero tax, not the Australian GST that was quoted", async () => {
		const s = await shop();
		const draft = await startDigital(s, "au-nz0", au);
		const order = await settle2(s, draft, 1295, nz);
		expect(order.taxTotal.amount).toBe(0);
		expect(order.taxLines).toEqual([]);
		expect(order.total.amount).toBe(1295);
	});

	it("NZ to AU: no Australian tax was quoted at checkout, the Australian address at the gateway brings it", async () => {
		const s = await shop();
		const draft = await startDigital(s, "nz-au", nz);
		expect((await s.ctx.kv.get<CheckoutDraftSnapshot>(draftKey(draft)))?.cart.taxTotal.amount).toBe(
			0,
		);
		const order = await settle2(s, draft, 1295, au);
		expect(order.taxTotal.amount).toBe(118);
		expect(order.total.amount).toBe(1295);
	});

	it("no address at checkout: tax comes from the gateway's address, whatever the settings become in between", async () => {
		const s = await shop();
		const draft = await startDigital(s, "noaddr");
		await s.ctx.kv.set("settings:taxMode", "stripe_tax"); // mode switched
		await s.ctx.kv.set("settings:pricesIncludeTax", false); // inclusive turned off
		s.getCol("tax_rates").clear(); // table emptied
		const order = await settle2(s, draft, 1295, au);
		expect(order.taxTotal.amount).toBe(118);
		expect(order.total.amount).toBe(1295);
		expect(order.inclusiveTax?.source).toBe("store");
		expect(JSON.stringify(order)).not.toContain("frozen");
	});

	it("resolved zero stays zero: a rate added after checkout does not reach a draft that matched none", async () => {
		const s = await shop({ rates: [] });
		const draft = await startDigital(s, "zero", au);
		expect((await s.ctx.kv.get<CheckoutDraftSnapshot>(draftKey(draft)))?.cart.taxLines).toEqual([]);
		s.getCol("tax_rates").set("au-gst", gst() as never); // the table is edited afterwards
		const order = await settle2(s, draft, 1295, au);
		expect(order.taxTotal.amount).toBe(0);
		expect(order.total.amount).toBe(1295);
	});

	it("an already-addressed draft keeps its quoted tax when the rate is edited afterwards", async () => {
		const s = await shop();
		const draft = await startDigital(s, "edited", au);
		s.getCol("tax_rates").set("au-gst", gst({ rate: 20 }) as never);
		const order = await settle2(s, draft, 1295, au);
		expect(order.taxTotal.amount).toBe(118);
		expect(order.taxLines[0]?.rate).toBe(10);
	});

	it("mixed freight: goods-only and both-base rates settle on the frozen table, in the order's lines", async () => {
		const goodsOnly = gst({ id: "g5", name: "Goods 5", rate: 5, priority: 1 });
		const both = gst({
			id: "b10",
			name: "Both 10",
			rate: 10,
			priority: 2,
			appliesToShipping: true,
		});
		const s = await shop({ rates: [goodsOnly, both], onShipping: false });
		await s.fill("mixfz", [["widget", 1]], { method: "post" });
		const checkout = await s.call("mixfz", "checkout/create-session", {});
		expect(checkout.status).toBe(200);
		// Later edits to the table and the freight setting do not touch this sale.
		s.getCol("tax_rates").set("g5", { ...goodsOnly, rate: 9 } as never);
		await s.ctx.kv.set("settings:taxAppliesToShipping", true);
		const order = await settle2(s, checkout.body.orderDraftId as string, 3045, au);
		expect(order.taxLines.map((l) => l.amount.amount)).toEqual([85, 269]);
		expect(order.total.amount).toBe(3045);
	});
});

describe("v4: included tax never exceeds what is paid", () => {
	it("two accepted 78% coupons: three cents paid, no tax larger than that, and the refund matches", async () => {
		const s = await shop();
		await s.fill("stack", [["widget", 1]], { method: "post", coupon: "A78" });
		expect((await s.call("stack", "cart/coupon", { code: "B78" })).status).toBe(200);
		const cart = (await s.call("stack", "cart", {}, "GET")).body.cart;
		expect(cart.discountTotal.amount).toBeGreaterThan(cart.subtotal.amount);
		expect(cart.total.amount).toBe(3); // 1950 - 3042 + 1095
		expect(cart.taxTotal.amount).toBeLessThanOrEqual(cart.total.amount);
		const { init, order } = await s.pay("stack");
		expect(init?.amount).toBe(3);
		expect(order?.paidTotal.amount).toBe(3);
		expect(order?.taxTotal.amount).toBeLessThanOrEqual(3);
		const refund = await refundOrder(s.ctx, {
			orderId: required(order, "an order").id,
			amount: aud(3),
			idempotencyKey: "stack-refund",
		});
		expect(refund.amount.amount).toBe(3);
	});

	it("whatever the discount, tax is within the total and goods plus freight tax are within the bases", () => {
		for (const onShipping of [true, false]) {
			for (let discount = 0; discount <= 5000; discount += 7) {
				const out = recalculate(
					cartOf([line("a", 1, 1950)], {
						shippingMethod: freight(1095),
						coupons: discount
							? [{ code: "X", discountAmount: aud(discount), freeShipping: false }]
							: [],
					}),
					tablePolicy([gst()], { onShipping }),
				);
				const paid = Math.max(0, 1950 - discount + 1095);
				if (out.total.amount !== paid || out.taxTotal.amount > out.total.amount) {
					throw new Error(
						`discount ${discount}: total ${out.total.amount}, tax ${out.taxTotal.amount}`,
					);
				}
				if (!onShipping) {
					// Untaxed freight: tax can only come from what is left of the goods.
					const goods = Math.max(0, 1950 - discount);
					if (out.taxTotal.amount > Math.ceil(goods / 11)) {
						throw new Error(`discount ${discount}: tax ${out.taxTotal.amount} above goods share`);
					}
				}
			}
		}
	});
});

describe("v4: trusted quotes are honoured the same in embedded and hosted checkout", () => {
	it("a saved trusted quote starts embedded checkout at the quoted total, as hosted does", async () => {
		const s = await shop({ stripe: true });
		await s.ctx.kv.set("settings:paymentProvider", "stripe");
		await s.ctx.kv.set("settings:checkoutMode", "embedded");
		await s.fill("emb", [["widget", 1]], { method: "post" });
		await trustedCall(
			s,
			"emb",
			"cart/contact",
			{ amount: aud(277), rate: 10, label: "GST" },
			"POST",
			{ email: "shopper@example.com", billingAddress: address, shippingAddress: address },
		);
		await s.ctx.kv.set("settings:taxMode", "stripe_tax"); // would refuse a store cart
		const intent = await s.call("emb", "checkout/create-intent", {
			customerEmail: "a@example.com",
		});
		expect(intent.status).toBe(200);
		expect(s.stripeCalls).toEqual([3045]);
		const draft = await s.ctx.kv.get<CheckoutDraftSnapshot>(
			draftKey(intent.body.orderDraftId as string),
		);
		expect(draft?.cart.taxTotal.amount).toBe(277);
		expect(draft?.cart.inclusiveTax).toEqual({ rate: 10, label: "GST" });
	});

	it("without a trusted quote the same Stripe Tax switch is refused in embedded checkout too", async () => {
		const s = await shop({ stripe: true });
		await s.ctx.kv.set("settings:paymentProvider", "stripe");
		await s.ctx.kv.set("settings:checkoutMode", "embedded");
		await s.fill("emb2", [["widget", 1]], { method: "post" });
		await s.ctx.kv.set("settings:taxMode", "stripe_tax");
		const intent = await s.call("emb2", "checkout/create-intent", {
			customerEmail: "a@example.com",
		});
		expect(intent.status).toBe(409);
		expect(intent.body.code).toBe("prices_include_tax_unsupported");
		expect(s.stripeCalls).toEqual([]);
	});
});
