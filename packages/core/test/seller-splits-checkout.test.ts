import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import {
	type InitCheckoutInput,
	type PaymentProviderCapabilities,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes } from "../src/routes/checkout";
import type { CartState, Order, SellerSplit, Vendor } from "../src/types";
import { ADMIN_USER, deliverWebhook, makeRouteContext } from "./helpers/route-harness";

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
function vendor(id: string, shipping: number, platformFeePercent = 0): Vendor {
	return {
		id,
		name: `Vendor ${id}`,
		email: `${id}@example.com`,
		onboardingStatus: "active",
		platformFeePercent,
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
 * A store selling the ticket as a physical product: `prod_ticket` is the
 * platform's own, `prod_ticket:<vendorId>` belongs to that vendor. The global
 * platform fee is 10%.
 */
function store(
	kv: Record<string, unknown>,
	vendors: Vendor[],
	options: {
		capabilities?: PaymentProviderCapabilities;
		fetchImpl?: Parameters<typeof makeRouteContext>[1];
	} = {},
) {
	const seen: InitCheckoutInput[] = [];
	const mock = createMockPaymentProvider();
	registerPaymentProvider({
		...mock,
		capabilities: options.capabilities ?? { splits: true, coupons: true },
		async initCheckout(ctx, input, creds) {
			seen.push(input);
			return mock.initCheckout(ctx, input, creds);
		},
	});
	const harness = makeRouteContext(
		{ "settings:defaultCurrency": "KES", "settings:connectPlatformFeePercent": 10, ...kv },
		options.fetchImpl,
	);
	const { ctx, getCol } = harness;
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return product && { ...product, data: { ...product.data, is_virtual: false } };
	};
	for (const v of vendors) getCol("vendors").set(v.id, v);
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
	) => {
		const res = (await routes[path]!.handler(
			{
				...ctx,
				input,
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
	return {
		...harness,
		seen,
		add: (productId: string) => call(cartRoutes as Routes, "cart/items", { productId }),
		cart: (path: string, input?: Record<string, unknown>, method?: string) =>
			call(cartRoutes as Routes, path, input, method),
		shipToKenya: () =>
			call(cartRoutes as Routes, "cart/contact", {
				email: "shopper@example.com",
				billingAddress: address,
				shippingAddress: address,
			}),
		/** Store a coupon owned by `vendorId` and apply it to the cart. */
		coupon: async (
			discountType: "fixed_cart" | "percent_cart",
			discountValue: number,
			vendorId: string,
		) => {
			const code = `OFF-${vendorId.toUpperCase()}`;
			getCol("coupons").set(code, {
				code,
				discountType,
				discountValue,
				currency: "KES",
				status: "active",
				excludeSaleItems: false,
				usageCount: 0,
				individualUse: false,
				vendorId,
			});
			return call(cartRoutes as Routes, "cart/coupon", { code });
		},
		createSession: () => call(checkoutRoutes as Routes, "checkout/create-session"),
		createIntent: () => call(checkoutRoutes as Routes, "checkout/create-intent"),
		/** The mock provider's webhook for a paid checkout; returns the order. */
		pay: async (orderDraftId: string, amount: number) => {
			const res = await deliverWebhook(
				ctx,
				JSON.stringify({
					id: `evt_${orderDraftId}`,
					type: "charge.succeeded",
					orderDraftId,
					paymentReference: `pay_${orderDraftId}`,
					checkoutReference: `mock_ref_${orderDraftId}`,
					amount,
					currency: "KES",
				}),
				{ "x-mock-signature": "signed" },
			);
			expect(res.status).toBe(200);
			return [...getCol("orders").entries()].map(([id, data]) => ({
				...data,
				id,
			}))[0] as unknown as Order;
		},
	};
}

const split = (
	vendorId: string | undefined,
	parts: { items: number; discount: number; shipping: number; tax: number },
	fee: { percent: number; amount: number },
	vendorAmount: number,
	accountReference?: string,
): SellerSplit => ({
	...(vendorId ? { vendorId } : {}),
	itemsSubtotal: kes(parts.items),
	discount: kes(parts.discount),
	shipping: kes(parts.shipping),
	tax: kes(parts.tax),
	platformFeePercent: fee.percent,
	platformFee: kes(fee.amount),
	vendorAmount: kes(vendorAmount),
	...(accountReference ? { accountReference } : {}),
});

describe("a Stripe Connect cart from one vendor, with a coupon, shipping and tax", () => {
	// Items 150,000 less a 10,000 coupon, 300 shipping, 10% tax on 140,000.
	const TOTAL = PRICE - 10_000 + 300 + 14_000;
	const FEE = 14_000;

	async function filled(fetchImpl: Parameters<typeof makeRouteContext>[1]) {
		const s = store({ ...CONNECT, ...TAX }, [vendor("v1", 300)], { fetchImpl });
		await s.add("prod_ticket:v1");
		await s.shipToKenya();
		const { cart } = (await s.coupon("fixed_cart", 10_000, "v1")).body as { cart: CartState };
		expect(cart.total.amount).toBe(TOTAL);
		return s;
	}

	it("is a destination charge whose application fee is 10% of the discounted items", async () => {
		const bodies: string[] = [];
		const s = await filled(async (_url, init) => {
			bodies.push(decodeURIComponent(String(init?.body)));
			return Response.json({ id: "pi_1", client_secret: "pi_1_secret" });
		});

		const intent = await s.createIntent();

		expect(intent.status).toBe(200);
		expect(bodies).toHaveLength(1);
		const form = new URLSearchParams(bodies[0]);
		expect(form.get("amount")).toBe(String(TOTAL));
		expect(form.get("application_fee_amount")).toBe(String(FEE));
		expect(form.get("transfer_data[destination]")).toBe("acct_v1");
		// No transfer amount: the vendor receives the charge less the fee.
		expect(form.has("transfer_data[amount]")).toBe(false);

		const draft = s.kvStore.get(`draft:${intent.body.orderDraftId}`) as { cart: CartState };
		expect(draft.cart.sellerSplits).toEqual([
			split(
				"v1",
				{ items: PRICE, discount: 10_000, shipping: 300, tax: 14_000 },
				{ percent: 10, amount: FEE },
				TOTAL - FEE,
				"acct_v1",
			),
		]);
	});

	it("sends the same fee and destination through Stripe's hosted checkout", async () => {
		const sessions: URLSearchParams[] = [];
		const s = await filled(async (url, init) => {
			if (url.endsWith("/coupons")) return Response.json({ id: "coupon_1" });
			sessions.push(new URLSearchParams(decodeURIComponent(String(init?.body))));
			return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" });
		});

		const session = await s.createSession();

		expect(session.status).toBe(200);
		expect(sessions).toHaveLength(1);
		const form = sessions[0]!;
		expect(form.get("payment_intent_data[application_fee_amount]")).toBe(String(FEE));
		expect(form.get("payment_intent_data[transfer_data][destination]")).toBe("acct_v1");
		expect(form.has("payment_intent_data[transfer_data][amount]")).toBe(false);
	});
});

describe("a split provider's cart from two vendors, with a coupon from each, shipping and tax", () => {
	// Two tickets, each 10% off by its vendor's own coupon, 300 and 400 shipping, 10% tax on
	// items and shipping.
	const TAXED = { ...TAX, "settings:taxAppliesToShipping": true };
	const TOTAL = 270_000 + 700 + 27_070;
	const v1 = split(
		"v1",
		{ items: PRICE, discount: 15_000, shipping: 300, tax: 13_530 },
		{ percent: 10, amount: 13_500 },
		135_330,
		"RS_v1",
	);
	const v2 = split(
		"v2",
		{ items: PRICE, discount: 15_000, shipping: 400, tax: 13_540 },
		{ percent: 20, amount: 27_000 },
		121_940,
		"RS_v2",
	);

	async function checkedOut() {
		const s = store({ ...MOCK, ...TAXED }, [vendor("v1", 300), vendor("v2", 400, 20)]);
		await s.add("prod_ticket:v1");
		await s.add("prod_ticket:v2");
		await s.shipToKenya();
		await s.coupon("percent_cart", 10, "v1");
		await s.coupon("percent_cart", 10, "v2");
		const session = await s.createSession();
		expect(session.status).toBe(200);
		return { s, orderDraftId: session.body.orderDraftId as string };
	}

	it("allocates each vendor their items, shipping and tax less the fee, and the platform its fees", async () => {
		const { s } = await checkedOut();

		expect(s.seen).toHaveLength(1);
		expect(s.seen[0]?.amount).toBe(TOTAL);
		expect(s.seen[0]?.allocations).toEqual([
			{ vendorId: "v1", accountReference: "RS_v1", amountMinor: 135_330 },
			{ vendorId: "v2", accountReference: "RS_v2", amountMinor: 121_940 },
		]);
		expect(s.seen[0]?.platformRemainderMinor).toBe(13_500 + 27_000);
	});

	it("records the per-seller table on the order, and the admin order detail returns it", async () => {
		const { s, orderDraftId } = await checkedOut();

		const order = await s.pay(orderDraftId, TOTAL);

		expect(order.sellerSplits).toEqual([v1, v2]);
		const detail = (await adminApiRoutes["admin/orders/item"]!.handler(
			{
				request: new Request(`http://test/admin/orders/item?id=${order.id}`),
				user: ADMIN_USER,
			} as unknown as RouteContext,
			s.ctx,
		)) as Response;
		const body = (await detail.json()) as { order: Order };
		expect(body.order.sellerSplits).toEqual([v1, v2]);
	});

	it("records what was sent to the provider, not what the vendor's fee became afterwards", async () => {
		const { s, orderDraftId } = await checkedOut();
		s.getCol("vendors").set("v1", vendor("v1", 300, 50) as never);

		const order = await s.pay(orderDraftId, TOTAL);

		expect(order.sellerSplits).toEqual([v1, v2]);
	});
});

describe("a split provider's cart from a vendor and the platform", () => {
	it("leaves the platform its own lines, shipping and tax, plus the fee", async () => {
		const s = store({ ...MOCK, ...TAX }, [vendor("v1", 300)]);
		await s.add("prod_ticket:v1");
		await s.add("prod_ticket");
		await s.shipToKenya();
		await s.cart("cart/shipping-method", { methodId: "courier" });

		const session = await s.createSession();

		expect(session.status).toBe(200);
		const total = 2 * PRICE + 800 + 30_000;
		expect(s.seen[0]?.amount).toBe(total);
		expect(s.seen[0]?.allocations).toEqual([
			{ vendorId: "v1", accountReference: "RS_v1", amountMinor: PRICE + 300 + 15_000 - 15_000 },
		]);
		expect(s.seen[0]?.platformRemainderMinor).toBe(PRICE + 500 + 15_000 + 15_000);

		const order = await s.pay(session.body.orderDraftId, total);
		expect(order.sellerSplits).toEqual([
			split(
				"v1",
				{ items: PRICE, discount: 0, shipping: 300, tax: 15_000 },
				{ percent: 10, amount: 15_000 },
				PRICE + 300,
				"RS_v1",
			),
			split(
				undefined,
				{ items: PRICE, discount: 0, shipping: 500, tax: 15_000 },
				{ percent: 0, amount: 0 },
				0,
			),
		]);
	});
});

describe("an order with none of a vendor's items", () => {
	it("has no per-seller table", async () => {
		const s = store(MOCK, [vendor("v1", 300)]);
		await s.add("prod_ticket");
		await s.shipToKenya();
		await s.cart("cart/shipping-method", { methodId: "courier" });
		const session = await s.createSession();
		expect(s.seen[0]?.allocations).toBeUndefined();

		const order = await s.pay(session.body.orderDraftId, PRICE + 500);

		expect(order.total.amount).toBe(PRICE + 500);
		expect(order.sellerSplits).toBeUndefined();
	});

	it("ignores a table left on the stored cart", async () => {
		const s = store(MOCK, []);
		await s.add("prod_ticket");
		await s.shipToKenya();
		const { cart } = (await s.cart("cart/shipping-method", { methodId: "courier" })).body as {
			cart: CartState;
		};
		await s.ctx.kv.set("cart:s1", {
			...cart,
			sellerSplits: [
				split(
					"v9",
					{ items: PRICE, discount: 0, shipping: 0, tax: 0 },
					{ percent: 0, amount: 0 },
					PRICE,
					"RS_v9",
				),
			],
		});
		const session = await s.createSession();

		const order = await s.pay(session.body.orderDraftId, PRICE + 500);

		expect(order.sellerSplits).toBeUndefined();
	});
});

describe("one seller per cart", () => {
	const ONE_SELLER = "one_seller_per_cart";
	const lines = async (s: ReturnType<typeof store>) =>
		((await s.cart("cart", {}, "GET")).body.cart as CartState).items.map(
			(line) => `${line.productId}x${line.quantity}`,
		);

	it.each([
		["another vendor's item to a vendor's cart", "prod_ticket:v1", "prod_ticket:v2"],
		["the platform's item to a vendor's cart", "prod_ticket:v1", "prod_ticket"],
		["a vendor's item to a cart of the platform's", "prod_ticket", "prod_ticket:v1"],
	])("refuses %s on Stripe Connect, and leaves the cart alone", async (_what, first, second) => {
		const s = store(CONNECT, [vendor("v1", 300), vendor("v2", 400)]);
		expect((await s.add(first)).status).toBe(200);

		const refused = await s.add(second);

		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe(ONE_SELLER);
		expect(refused.body.error).toMatch(/one seller/i);
		expect(refused.body.error).toMatch(/new cart/i);
		expect(await lines(s)).toEqual([`${first}x1`]);
	});

	it("takes more of the same vendor's items on Stripe Connect", async () => {
		const s = store(CONNECT, [vendor("v1", 300)]);
		await s.add("prod_ticket:v1");

		expect((await s.add("prod_ticket:v1")).status).toBe(200);

		expect(await lines(s)).toEqual(["prod_ticket:v1x2"]);
	});

	it("takes the other seller's item once the cart is cleared", async () => {
		const s = store(CONNECT, [vendor("v1", 300), vendor("v2", 400)]);
		await s.add("prod_ticket:v1");
		expect((await s.add("prod_ticket:v2")).status).toBe(409);

		await s.cart("cart/clear");

		expect((await s.add("prod_ticket:v2")).status).toBe(200);
		expect(await lines(s)).toEqual(["prod_ticket:v2x1"]);
	});

	it("does not apply to a provider that splits one payment", async () => {
		const s = store(MOCK, [vendor("v1", 300), vendor("v2", 400)]);

		for (const productId of ["prod_ticket:v1", "prod_ticket:v2", "prod_ticket"]) {
			expect((await s.add(productId)).status).toBe(200);
		}
		expect(await lines(s)).toHaveLength(3);
	});

	it("applies to any other provider unless it says it takes several sellers", async () => {
		const one = store(MOCK, [vendor("v1", 300), vendor("v2", 400)], { capabilities: {} });
		await one.add("prod_ticket:v1");
		expect((await one.add("prod_ticket:v2")).body.code).toBe(ONE_SELLER);

		resetPaymentProviders();
		const several = store(MOCK, [vendor("v1", 300), vendor("v2", 400)], {
			capabilities: { multiSellerCheckout: true },
		});
		await several.add("prod_ticket:v1");
		expect((await several.add("prod_ticket:v2")).status).toBe(200);
	});

	it("does not apply on Stripe with Connect off, where the platform is the only seller", async () => {
		const s = store(STRIPE, [vendor("v1", 300), vendor("v2", 400)]);

		for (const productId of ["prod_ticket:v1", "prod_ticket:v2", "prod_ticket"]) {
			expect((await s.add(productId)).status).toBe(200);
		}
	});

	it("is the backstop at both checkouts for a cart that already holds two sellers", async () => {
		// Filled while Connect was off, as a restored cart might have been.
		const s = store(STRIPE, [vendor("v1", 300), vendor("v2", 400)]);
		await s.add("prod_ticket:v1");
		await s.add("prod_ticket:v2");
		await s.ctx.kv.set("settings:connectEnabled", true);
		await s.shipToKenya();

		// The harness throws on outbound HTTP, so reaching Stripe fails the test.
		for (const refused of [await s.createIntent(), await s.createSession()]) {
			expect(refused.status).toBe(501);
			expect(refused.body.code).toBe(ONE_SELLER);
			expect(refused.body.error).toMatch(/one seller/i);
		}
		expect([...s.kvStore.keys()].filter((key) => /^(draft|lock):/.test(key))).toEqual([]);
	});
});
