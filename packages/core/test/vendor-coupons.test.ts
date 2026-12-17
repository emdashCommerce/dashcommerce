import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import {
	type InitCheckoutInput,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes } from "../src/routes/checkout";
import type { CartState, Coupon, SellerSplit, Vendor } from "../src/types";
import { ADMIN_USER, EDITOR_USER, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const MOCK = {
	"settings:paymentProvider": "mock",
	"settings:mockSecretKey": "mock-secret-key",
	"settings:mockWebhookSecret": "test-secret",
};
const STRIPE = { "settings:stripeSecretKey": "sk_test_x" };
const CONNECT = { ...STRIPE, "settings:connectEnabled": true };
/** 10% tax on items, not on shipping. */
const TAX = { "settings:flatTaxRatePercent": 10 };
const PRICE = 150_000;
const NO_LINE = "Coupon does not apply to any item in cart.";

const kes = (amount: number) => ({ currency: "KES", amount });
const address = {
	firstName: "Ada",
	lastName: "Shopper",
	line1: "1 Road",
	city: "Town",
	region: "",
	postalCode: "",
	country: "KE",
};

/** Ready to sell on Stripe Connect and on the mock provider; ships to Kenya for `shipping`. */
function vendor(id: string, shipping: number): Vendor {
	return {
		id,
		name: `Vendor ${id}`,
		email: `${id}@example.com`,
		onboardingStatus: "active",
		platformFeePercent: 0,
		detailsSubmitted: true,
		chargesEnabled: true,
		payoutsEnabled: true,
		stripeAccountId: `acct_${id}`,
		paymentAccounts: {
			mock: { accountReference: `RS_${id}`, status: "active", updatedAt: "2026-01-01T00:00:00Z" },
		},
		shippingRules: [{ countries: ["KE"], fee: { KES: shipping } }],
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;

/**
 * A store selling the 1,500.00 ticket as a physical product: `prod_ticket` is
 * the platform's own, `prod_ticket:<vendorId>` belongs to that vendor, and so
 * does `prod_ticket:<vendorId>:b`, a second product of theirs. v1 ships for
 * 300 and v2 for 400, the platform's courier is 500, and the platform fee is
 * 10%.
 */
function store(kv: Record<string, unknown>, fetchImpl?: Parameters<typeof makeRouteContext>[1]) {
	const seen: InitCheckoutInput[] = [];
	const mock = createMockPaymentProvider();
	registerPaymentProvider({
		...mock,
		capabilities: { splits: true, coupons: true },
		async initCheckout(ctx, input, creds) {
			seen.push(input);
			return mock.initCheckout(ctx, input, creds);
		},
	});
	const harness = makeRouteContext(
		{ "settings:defaultCurrency": "KES", "settings:connectPlatformFeePercent": 10, ...kv },
		fetchImpl,
	);
	const { ctx, getCol, kvStore } = harness;
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return product && { ...product, data: { ...product.data, is_virtual: false } };
	};
	for (const v of [vendor("v1", 300), vendor("v2", 400)]) getCol("vendors").set(v.id, v);
	getCol("shipping_zones").set("ke", { name: "Kenya", order: 0, locations: [{ country: "KE" }] });
	getCol("shipping_methods").set("courier", {
		title: "Courier",
		enabled: true,
		zoneId: "ke",
		config: { type: "flat_rate", amount: kes(500) },
	});

	const call = async (
		routes: Routes,
		path: string,
		input: Record<string, unknown> = {},
		method = "POST",
		user?: typeof ADMIN_USER,
	) => {
		const res = (await routes[path.split("?")[0]!]!.handler(
			{
				...ctx,
				input,
				user,
				request: new Request(`https://shop.example/${path}`, {
					method,
					headers: { Cookie: "dashcommerce_sid=s1" },
				}),
			} as RouteContext,
			ctx as never,
		)) as Response;
		// biome-ignore lint/suspicious/noExplicitAny: route bodies are read loosely in assertions
		return { status: res.status, body: (await res.json()) as any };
	};
	const cart = (path: string, input?: Record<string, unknown>, method?: string) =>
		call(cartRoutes as Routes, path, input, method);
	/** The split checkout kept for the order, checked against the amount it charged. */
	const splitsOf = (orderDraftId: string, charged: number): SellerSplit[] => {
		const draft = kvStore.get(`draft:${orderDraftId}`) as { cart: CartState };
		expect(draft.cart.total.amount).toBe(charged);
		expectExact(draft.cart.sellerSplits ?? [], charged);
		return draft.cart.sellerSplits ?? [];
	};
	return {
		...harness,
		seen,
		cart,
		/** Add the products, ship to Kenya and, with a line of the platform's, pick the courier. */
		fill: async (...productIds: string[]) => {
			for (const productId of productIds) {
				expect((await cart("cart/items", { productId })).status).toBe(200);
			}
			await cart("cart/contact", {
				email: "shopper@example.com",
				billingAddress: address,
				shippingAddress: address,
			});
			if (productIds.includes("prod_ticket")) {
				expect((await cart("cart/shipping-method", { methodId: "courier" })).status).toBe(200);
			}
		},
		/** Store a coupon: 10% off the cart unless `fields` say otherwise. */
		coupon: (code: string, fields: Partial<Coupon> = {}) =>
			getCol("coupons").set(code, {
				code,
				discountType: "percent_cart",
				discountValue: 10,
				currency: "KES",
				status: "active",
				excludeSaleItems: false,
				usageCount: 0,
				individualUse: false,
				...fields,
			}),
		apply: (code: string) => cart("cart/coupon", { code }),
		current: async () => (await cart("cart", {}, "GET")).body.cart as CartState,
		/** Hosted checkout on the split provider: the per-seller table it kept for the order. */
		checkout: async (charged: number) => {
			const session = await call(checkoutRoutes as Routes, "checkout/create-session");
			expect(session.body.error).toBeUndefined();
			expect(session.status).toBe(200);
			expect(seen.at(-1)?.amount).toBe(charged);
			const splits = splitsOf(session.body.orderDraftId, charged);
			expect(seen.at(-1)?.allocations).toEqual(
				splits.flatMap((seller) =>
					seller.vendorId
						? [
								{
									vendorId: seller.vendorId,
									accountReference: seller.accountReference,
									amountMinor: seller.vendorAmount.amount,
								},
							]
						: [],
				),
			);
			return splits;
		},
		createSession: () => call(checkoutRoutes as Routes, "checkout/create-session"),
		createIntent: () => call(checkoutRoutes as Routes, "checkout/create-intent"),
		splitsOf,
		admin: (
			path: string,
			input: Record<string, unknown>,
			user: typeof ADMIN_USER | undefined,
			method = "POST",
		) => call(adminApiRoutes as unknown as Routes, path, input, method, user),
	};
}

/** The sellers add up to the charge, and a vendor's fee and payout to their part of it. */
function expectExact(splits: SellerSplit[], charged: number) {
	let sum = 0;
	for (const s of splits) {
		const part = s.itemsSubtotal.amount - s.discount.amount + s.shipping.amount + s.tax.amount;
		sum += part;
		expect(s.platformFee.amount + s.vendorAmount.amount).toBe(s.vendorId ? part : 0);
	}
	expect(sum).toBe(charged);
}

/** `[seller, items, discount, shipping, tax, platform fee, paid to the vendor]` */
type Row = [string, number, number, number, number, number, number];
const rows = (splits: SellerSplit[]): Row[] =>
	splits.map((s) => [
		s.vendorId ?? "platform",
		s.itemsSubtotal.amount,
		s.discount.amount,
		s.shipping.amount,
		s.tax.amount,
		s.platformFee.amount,
		s.vendorAmount.amount,
	]);

const lineOf = (cart: CartState, productId: string) =>
	cart.items.find((item) => item.productId === productId)!.lineId;

const THREE_SELLERS = ["prod_ticket:v1", "prod_ticket:v2", "prod_ticket"];
// No coupon: fee 15,000 and tax 15,000 on each vendor's 150,000.
const V1_UNTOUCHED: Row = ["v1", PRICE, 0, 300, 15_000, 15_000, PRICE + 300];
const V2_UNTOUCHED: Row = ["v2", PRICE, 0, 400, 15_000, 15_000, PRICE + 400];
const PLATFORM_UNTOUCHED: Row = ["platform", PRICE, 0, 500, 15_000, 0, 0];

describe("a vendor's coupon in a cart from two vendors and the platform", () => {
	it("discounts only that vendor's lines, and comes off only that vendor's payout", async () => {
		const s = store({ ...MOCK, ...TAX });
		await s.fill(...THREE_SELLERS);
		s.coupon("V1TEN", { vendorId: "v1" });

		const { status, body } = await s.apply("V1TEN");

		expect(status).toBe(200);
		const cart = body.cart as CartState;
		expect(cart.coupons).toEqual([
			{
				code: "V1TEN",
				discountAmount: kes(15_000),
				freeShipping: false,
				vendorId: "v1",
				lineDiscounts: { [lineOf(cart, "prod_ticket:v1")]: 15_000 },
			},
		]);
		expect(cart.discountTotal.amount).toBe(15_000);
		// Tax is 10% of the 435,000 left.
		const total = 3 * PRICE - 15_000 + 1_200 + 43_500;
		expect(cart.total.amount).toBe(total);

		// The fee falls with the discount: 10% of 135,000.
		expect(rows(await s.checkout(total))).toEqual([
			["v1", PRICE, 15_000, 300, 13_500, 13_500, 135_300],
			V2_UNTOUCHED,
			PLATFORM_UNTOUCHED,
		]);
	});

	it("is capped at that vendor's lines when it is a fixed amount larger than them", async () => {
		const s = store({ ...MOCK, ...TAX });
		await s.fill(...THREE_SELLERS);
		s.coupon("V1BIG", { vendorId: "v1", discountType: "fixed_cart", discountValue: 200_000 });

		const cart = (await s.apply("V1BIG")).body.cart as CartState;

		expect(cart.coupons[0]?.discountAmount).toEqual(kes(PRICE));
		expect(cart.coupons[0]?.lineDiscounts).toEqual({ [lineOf(cart, "prod_ticket:v1")]: PRICE });
		const total = 2 * PRICE + 1_200 + 30_000;
		expect(cart.total.amount).toBe(total);
		// The vendor is still paid their shipping; the other sellers lose nothing.
		expect(rows(await s.checkout(total))).toEqual([
			["v1", PRICE, PRICE, 300, 0, 0, 300],
			V2_UNTOUCHED,
			PLATFORM_UNTOUCHED,
		]);
	});

	it("divides a fixed amount over that vendor's lines by largest remainder", async () => {
		const s = store(MOCK);
		await s.fill("prod_ticket:v1", "prod_ticket:v1:b", "prod_ticket:v1:b", "prod_ticket:v2");
		s.coupon("V1FIXED", { vendorId: "v1", discountType: "fixed_cart", discountValue: 100_001 });

		const cart = (await s.apply("V1FIXED")).body.cart as CartState;

		// 100,001 over 150,000 and 300,000 is 33,333.67 and 66,667.33.
		expect(cart.coupons[0]?.lineDiscounts).toEqual({
			[lineOf(cart, "prod_ticket:v1")]: 33_334,
			[lineOf(cart, "prod_ticket:v1:b")]: 66_667,
		});
		const total = 4 * PRICE - 100_001 + 700;
		expect(rows(await s.checkout(total))).toEqual([
			["v1", 3 * PRICE, 100_001, 300, 0, 35_000, 3 * PRICE - 100_001 + 300 - 35_000],
			["v2", PRICE, 0, 400, 0, 15_000, PRICE + 400 - 15_000],
		]);
	});

	it("is refused when the cart has none of that vendor's lines", async () => {
		const s = store(MOCK);
		await s.fill("prod_ticket:v2", "prod_ticket");
		s.coupon("V1TEN", { vendorId: "v1" });

		const refused = await s.apply("V1TEN");

		expect(refused.status).toBe(409);
		expect(refused.body.error).toBe(NO_LINE);
		const cart = await s.current();
		expect(cart.coupons).toEqual([]);
		expect(cart.discountTotal.amount).toBe(0);
	});

	it("is dropped when that vendor's last line leaves the cart", async () => {
		const s = store(MOCK);
		await s.fill("prod_ticket:v1", "prod_ticket:v2");
		s.coupon("V1TEN", { vendorId: "v1" });
		const applied = (await s.apply("V1TEN")).body.cart as CartState;
		expect(applied.discountTotal.amount).toBe(15_000);

		const lineId = lineOf(applied, "prod_ticket:v1");
		const after = (await s.cart(`cart/item?lineId=${lineId}`, {}, "DELETE")).body.cart as CartState;

		expect(after.coupons).toEqual([]);
		expect(after.discountTotal.amount).toBe(0);
		expect(after.total.amount).toBe(PRICE + 400);
	});

	it("follows the vendor's lines as their quantity changes", async () => {
		const s = store(MOCK);
		await s.fill("prod_ticket:v1", "prod_ticket:v2");
		s.coupon("V1TEN", { vendorId: "v1" });
		await s.apply("V1TEN");

		const more = (await s.cart("cart/items", { productId: "prod_ticket:v1" })).body
			.cart as CartState;

		expect(more.coupons[0]?.lineDiscounts).toEqual({ [lineOf(more, "prod_ticket:v1")]: 30_000 });
		expect(more.discountTotal.amount).toBe(30_000);
	});
});

describe("the platform's coupon in a cart from two vendors and the platform", () => {
	it("discounts only the platform's own line, and leaves every vendor's payout alone", async () => {
		const s = store({ ...MOCK, ...TAX });
		await s.fill(...THREE_SELLERS);
		s.coupon("STORE10");

		const cart = (await s.apply("STORE10")).body.cart as CartState;

		expect(cart.coupons).toEqual([
			{
				code: "STORE10",
				discountAmount: kes(15_000),
				freeShipping: false,
				lineDiscounts: { [lineOf(cart, "prod_ticket")]: 15_000 },
			},
		]);
		const total = 3 * PRICE - 15_000 + 1_200 + 43_500;
		expect(rows(await s.checkout(total))).toEqual([
			V1_UNTOUCHED,
			V2_UNTOUCHED,
			["platform", PRICE, 15_000, 500, 13_500, 0, 0],
		]);
	});

	it("is refused when the cart holds vendors' lines only", async () => {
		const s = store(MOCK);
		await s.fill("prod_ticket:v1", "prod_ticket:v2");
		s.coupon("STORE10");

		const refused = await s.apply("STORE10");

		expect(refused.status).toBe(409);
		expect(refused.body.error).toBe(NO_LINE);
		expect((await s.current()).coupons).toEqual([]);
	});
});

describe("coupons from different owners in one cart", () => {
	it("each come off their own seller", async () => {
		const s = store({ ...MOCK, ...TAX });
		await s.fill(...THREE_SELLERS);
		s.coupon("V1TEN", { vendorId: "v1" });
		s.coupon("V2FIXED", { vendorId: "v2", discountType: "fixed_cart", discountValue: 20_000 });
		s.coupon("STORE10");
		await s.apply("V1TEN");
		await s.apply("V2FIXED");

		const cart = (await s.apply("STORE10")).body.cart as CartState;

		expect(cart.coupons.map((c) => [c.code, c.vendorId, c.lineDiscounts])).toEqual([
			["V1TEN", "v1", { [lineOf(cart, "prod_ticket:v1")]: 15_000 }],
			["V2FIXED", "v2", { [lineOf(cart, "prod_ticket:v2")]: 20_000 }],
			["STORE10", undefined, { [lineOf(cart, "prod_ticket")]: 15_000 }],
		]);
		expect(cart.discountTotal.amount).toBe(50_000);
		const total = 3 * PRICE - 50_000 + 1_200 + 40_000;
		expect(rows(await s.checkout(total))).toEqual([
			["v1", PRICE, 15_000, 300, 13_500, 13_500, 135_300],
			["v2", PRICE, 20_000, 400, 13_000, 13_000, 130_400],
			["platform", PRICE, 15_000, 500, 13_500, 0, 0],
		]);
	});
});

describe("two coupons of one vendor's that together take more than that vendor's lines", () => {
	it("are refused at checkout, not taken from the other seller", async () => {
		const s = store(MOCK);
		await s.fill("prod_ticket:v1", "prod_ticket:v2");
		s.coupon("V1A", { vendorId: "v1", discountValue: 60 });
		s.coupon("V1B", { vendorId: "v1", discountValue: 60 });
		await s.apply("V1A");
		const cart = (await s.apply("V1B")).body.cart as CartState;
		expect(cart.discountTotal.amount).toBe(180_000);

		const refused = await s.createSession();

		expect(refused.status).toBe(409);
		expect(refused.body.error).toMatch(/discounts are larger/);
		expect(s.seen).toEqual([]);
		expect([...s.kvStore.keys()].filter((key) => key.startsWith("draft:"))).toEqual([]);
	});
});

describe("free shipping on a marketplace", () => {
	const SHIPPING = { discountType: "free_shipping", discountValue: 0 } as const;

	it("from a vendor's coupon covers that vendor's fee only", async () => {
		const s = store(MOCK);
		s.coupon("V1SHIP", { ...SHIPPING, vendorId: "v1" });
		for (const productId of THREE_SELLERS) await s.cart("cart/items", { productId });
		// Applied before the courier is picked: the platform's rate stays 500.
		await s.apply("V1SHIP");
		await s.fill();
		const cart = (await s.cart("cart/shipping-method", { methodId: "courier" })).body
			.cart as CartState;

		expect(cart.vendorShipping).toEqual([
			{ vendorId: "v1", vendorName: "Vendor v1", amount: kes(0) },
			{ vendorId: "v2", vendorName: "Vendor v2", amount: kes(400) },
		]);
		expect(cart.shippingMethod?.amount).toEqual(kes(500));
		expect(cart.shippingTotal.amount).toBe(900);
		const total = 3 * PRICE + 900;
		expect(rows(await s.checkout(total))).toEqual([
			["v1", PRICE, 0, 0, 0, 15_000, PRICE - 15_000],
			["v2", PRICE, 0, 400, 0, 15_000, PRICE + 400 - 15_000],
			["platform", PRICE, 0, 500, 0, 0, 0],
		]);
	});

	it("from a vendor's coupon is applied and taken back as the coupon is", async () => {
		const s = store(MOCK);
		s.coupon("V1SHIP", { ...SHIPPING, vendorId: "v1" });
		await s.fill("prod_ticket:v1", "prod_ticket:v2");

		const applied = (await s.apply("V1SHIP")).body.cart as CartState;
		expect(applied.shippingTotal.amount).toBe(400);
		expect(applied.total.amount).toBe(2 * PRICE + 400);

		const removed = (await s.cart("cart/coupon/remove?code=V1SHIP", {}, "DELETE")).body
			.cart as CartState;
		expect(removed.shippingTotal.amount).toBe(700);
		expect(removed.total.amount).toBe(2 * PRICE + 700);
	});

	it("from the platform's coupon covers the platform's method only", async () => {
		const s = store(MOCK);
		s.coupon("STORESHIP", SHIPPING);
		for (const productId of THREE_SELLERS) await s.cart("cart/items", { productId });
		await s.apply("STORESHIP");
		await s.fill();
		const cart = (await s.cart("cart/shipping-method", { methodId: "courier" })).body
			.cart as CartState;

		expect(cart.shippingMethod?.amount).toEqual(kes(0));
		expect(cart.vendorShipping?.map((fee) => fee.amount.amount)).toEqual([300, 400]);
		expect(cart.shippingTotal.amount).toBe(700);
		const total = 3 * PRICE + 700;
		expect(rows(await s.checkout(total))).toEqual([
			["v1", PRICE, 0, 300, 0, 15_000, PRICE + 300 - 15_000],
			["v2", PRICE, 0, 400, 0, 15_000, PRICE + 400 - 15_000],
			["platform", PRICE, 0, 0, 0, 0, 0],
		]);
	});
});

describe("what a stored cart says about its coupons", () => {
	it("is ignored at checkout: the owner and the per-line amounts come from the stored records", async () => {
		const s = store({ ...MOCK, ...TAX });
		await s.fill("prod_ticket:v1", "prod_ticket:v2");
		s.coupon("V1TEN", { vendorId: "v1" });
		const cart = (await s.apply("V1TEN")).body.cart as CartState;
		const total = 2 * PRICE - 15_000 + 700 + 28_500;
		expect(cart.total.amount).toBe(total);

		// Same totals, but the discount moved onto the other vendor.
		await s.ctx.kv.set("cart:s1", {
			...cart,
			coupons: [
				{
					...cart.coupons[0],
					vendorId: "v2",
					lineDiscounts: { [lineOf(cart, "prod_ticket:v2")]: 15_000 },
				},
			],
		});

		expect(rows(await s.checkout(total))).toEqual([
			["v1", PRICE, 15_000, 300, 13_500, 13_500, 135_300],
			V2_UNTOUCHED,
		]);
		expect((await s.current()).coupons[0]).toEqual(cart.coupons[0]!);
	});

	it("is ignored at checkout when it has lost its per-line amounts", async () => {
		const s = store(MOCK);
		await s.fill("prod_ticket:v1", "prod_ticket:v2");
		s.coupon("V1TEN", { vendorId: "v1" });
		const cart = (await s.apply("V1TEN")).body.cart as CartState;
		await s.ctx.kv.set("cart:s1", {
			...cart,
			coupons: [{ code: "V1TEN", discountAmount: kes(15_000), freeShipping: false }],
		});

		expect(rows(await s.checkout(2 * PRICE - 15_000 + 700))).toEqual([
			["v1", PRICE, 15_000, 300, 0, 13_500, PRICE - 15_000 + 300 - 13_500],
			["v2", PRICE, 0, 400, 0, 15_000, PRICE + 400 - 15_000],
		]);
	});
});

describe("a vendor's coupon on Stripe Connect", () => {
	it("takes the application fee on the discounted items", async () => {
		const bodies: string[] = [];
		const s = store({ ...CONNECT, ...TAX }, async (_url, init) => {
			bodies.push(decodeURIComponent(String(init?.body)));
			return Response.json({ id: "pi_1", client_secret: "pi_1_secret" });
		});
		await s.fill("prod_ticket:v1");
		s.coupon("V1TEN", { vendorId: "v1" });
		await s.apply("V1TEN");

		const intent = await s.createIntent();

		expect(intent.status).toBe(200);
		const total = PRICE - 15_000 + 300 + 13_500;
		const form = new URLSearchParams(bodies[0]);
		expect(form.get("amount")).toBe(String(total));
		expect(form.get("application_fee_amount")).toBe("13500");
		expect(form.get("transfer_data[destination]")).toBe("acct_v1");
		expect(rows(s.splitsOf(intent.body.orderDraftId, total))).toEqual([
			["v1", PRICE, 15_000, 300, 13_500, 13_500, 135_300],
		]);
	});

	it("refuses the platform's coupon on a cart of a vendor's items", async () => {
		const s = store(CONNECT);
		await s.fill("prod_ticket:v1");
		s.coupon("STORE10");

		const refused = await s.apply("STORE10");

		expect(refused.status).toBe(409);
		expect(refused.body.error).toBe(NO_LINE);
	});
});

describe("a store on Stripe with Connect off", () => {
	it("applies a coupon to every line, whoever owns the coupon or the product", async () => {
		for (const vendorId of [undefined, "v1"]) {
			const s = store({ ...STRIPE, ...TAX });
			await s.fill(...THREE_SELLERS);
			s.coupon("TEN", vendorId ? { vendorId } : {});

			const cart = (await s.apply("TEN")).body.cart as CartState;

			expect(cart.coupons).toEqual([
				{
					code: "TEN",
					discountAmount: kes(45_000),
					freeShipping: false,
					lineDiscounts: Object.fromEntries(cart.items.map((item) => [item.lineId, 15_000])),
				},
			]);
			// The platform ships every line itself, for the courier's 500.
			expect(cart.total.amount).toBe(3 * PRICE - 45_000 + 500 + 40_500);
			resetPaymentProviders();
		}
	});

	it("gives a vendor-owned free-shipping coupon the platform's shipping, as any coupon", async () => {
		const s = store(STRIPE);
		s.coupon("SHIP", { discountType: "free_shipping", discountValue: 0, vendorId: "v1" });
		await s.cart("cart/items", { productId: "prod_ticket:v2" });
		await s.apply("SHIP");
		await s.fill();

		const cart = (await s.cart("cart/shipping-method", { methodId: "courier" })).body
			.cart as CartState;

		expect(cart.vendorShipping).toBeUndefined();
		expect(cart.shippingTotal.amount).toBe(0);
	});
});

describe("who may set a coupon's owner", () => {
	const stored = (s: ReturnType<typeof store>, id: string) =>
		s.getCol("coupons").get(id) as unknown as Coupon | undefined;
	const onlyCoupon = (s: ReturnType<typeof store>) =>
		[...s.getCol("coupons").values()] as unknown as Coupon[];

	it("an Admin creates a coupon owned by a vendor, and the list returns the owner", async () => {
		const s = store(MOCK);

		const created = await s.admin("admin/coupons", { code: "v1ten", vendorId: "v1" }, ADMIN_USER);

		expect(created.status).toBe(200);
		expect(created.body.coupon.vendorId).toBe("v1");
		const list = await s.admin("admin/coupons", {}, EDITOR_USER, "GET");
		expect(list.body.items.map((c: Coupon) => [c.code, c.vendorId])).toEqual([["V1TEN", "v1"]]);
	});

	it("refuses a vendor that does not exist", async () => {
		const s = store(MOCK);

		const refused = await s.admin("admin/coupons", { code: "GHOST", vendorId: "v9" }, ADMIN_USER);

		expect(refused.status).toBe(400);
		expect(refused.body.error).toMatch(/vendor/i);
		expect(onlyCoupon(s)).toEqual([]);
	});

	it.each([
		["an Editor", EDITOR_USER],
		["a caller who is not signed in", undefined],
	])("refuses %s setting an owner on a new coupon", async (_who, user) => {
		const s = store(MOCK);

		const refused = await s.admin("admin/coupons", { code: "V1TEN", vendorId: "v1" }, user);

		expect(refused.status).toBe(403);
		expect(refused.body.error.code).toBe("ADMIN_ONLY");
		expect(onlyCoupon(s)).toEqual([]);
	});

	it("still lets an Editor create and edit the platform's coupons", async () => {
		const s = store(MOCK);

		const created = await s.admin("admin/coupons", { code: "STORE10", vendorId: "" }, EDITOR_USER);
		expect(created.status).toBe(200);
		const id = created.body.coupon.id as string;
		const edited = await s.admin(
			`admin/coupons/item?id=${id}`,
			{ code: "STORE10", discountValue: 20 },
			EDITOR_USER,
		);

		expect(edited.status).toBe(200);
		expect(stored(s, id)?.discountValue).toBe(20);
		expect(stored(s, id)?.vendorId).toBeUndefined();
	});

	it("refuses an Editor giving the platform's coupon to a vendor", async () => {
		const s = store(MOCK);
		s.coupon("STORE10");

		const refused = await s.admin(
			"admin/coupons/item?id=STORE10",
			{ code: "STORE10", vendorId: "v1" },
			EDITOR_USER,
		);

		expect(refused.status).toBe(403);
		expect(stored(s, "STORE10")?.vendorId).toBeUndefined();
	});

	it("refuses an Editor editing, disowning or deleting a vendor's coupon", async () => {
		const s = store(MOCK);
		s.coupon("V1TEN", { vendorId: "v1" });
		const before = stored(s, "V1TEN");

		for (const [input, method] of [
			[{ code: "V1TEN", discountValue: 90 }, "POST"],
			[{ code: "V1TEN", vendorId: "" }, "POST"],
			[{}, "DELETE"],
		] as const) {
			const refused = await s.admin("admin/coupons/item?id=V1TEN", input, EDITOR_USER, method);

			expect(refused.status).toBe(403);
			expect(refused.body.error.code).toBe("ADMIN_ONLY");
			expect(stored(s, "V1TEN")).toEqual(before!);
		}
	});

	it("lets an Admin move, keep and clear the owner", async () => {
		const s = store(MOCK);
		s.coupon("V1TEN", { vendorId: "v1" });
		const edit = (input: Record<string, unknown>) =>
			s.admin("admin/coupons/item?id=V1TEN", { code: "V1TEN", ...input }, ADMIN_USER);

		expect((await edit({ vendorId: "v2" })).status).toBe(200);
		expect(stored(s, "V1TEN")?.vendorId).toBe("v2");

		// An edit that does not mention the owner leaves it alone.
		expect((await edit({ discountValue: 20 })).status).toBe(200);
		expect(stored(s, "V1TEN")?.vendorId).toBe("v2");

		expect((await edit({ vendorId: "v9" })).status).toBe(400);
		expect(stored(s, "V1TEN")?.vendorId).toBe("v2");

		expect((await edit({ vendorId: "" })).status).toBe(200);
		expect(stored(s, "V1TEN")?.vendorId).toBeUndefined();
	});
});
