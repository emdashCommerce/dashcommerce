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
import type { CartState, Order, Vendor, VendorShippingRule } from "../src/types";
import { ADMIN_USER, EDITOR_USER, deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const MOCK = {
	"settings:paymentProvider": "mock",
	"settings:mockSecretKey": "mock-secret-key",
	"settings:mockWebhookSecret": "test-secret",
};
const STRIPE = { "settings:stripeSecretKey": "sk_test_x" };
const CONNECT = { ...STRIPE, "settings:connectEnabled": true };
const PRICE = 150_000;

const kes = (amount: number) => ({ currency: "KES", amount });
const toKenya = (fee: number): VendorShippingRule[] => [{ countries: ["KE"], fee: { KES: fee } }];
const address = (country: string) => ({
	firstName: "Ada",
	lastName: "Shopper",
	line1: "1 Road",
	city: "Town",
	region: "",
	postalCode: "",
	country,
});

/** A vendor who is ready to sell on Stripe Connect and on the mock provider. */
function vendor(id: string, shippingRules?: VendorShippingRule[]): Vendor {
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
		...(shippingRules ? { shippingRules } : {}),
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;

/**
 * A store selling the ticket as a physical product: `prod_ticket` is the
 * platform's own, `prod_ticket:<vendorId>` belongs to that vendor. Ids added
 * to `digital` stay digital.
 */
function store(
	kv: Record<string, unknown>,
	vendors: Vendor[],
	fetchImpl?: Parameters<typeof makeRouteContext>[1],
) {
	const seen: InitCheckoutInput[] = [];
	const mock = createMockPaymentProvider();
	registerPaymentProvider({
		...mock,
		capabilities: { splits: true },
		async initCheckout(ctx, input, creds) {
			seen.push(input);
			return mock.initCheckout(ctx, input, creds);
		},
	});
	const harness = makeRouteContext(
		{ "settings:defaultCurrency": "KES", "settings:enabledCurrencies": ["KES", "USD"], ...kv },
		fetchImpl,
	);
	const { ctx, getCol, kvStore } = harness;
	const digital = new Set<string>();
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return product && { ...product, data: { ...product.data, is_virtual: digital.has(args[1]) } };
	};
	for (const v of vendors) getCol("vendors").set(v.id, v);

	const call = async (
		routes: Routes,
		path: string,
		input: Record<string, unknown> = {},
		method = "POST",
	) => {
		const res = (await routes[path.split("?")[0]!]!.handler(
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
		digital,
		call,
		add: (productId: string) => call(cartRoutes as Routes, "cart/items", { productId }),
		/** Email plus the same billing and shipping address in `country`. */
		shipTo: (country: string) =>
			call(cartRoutes as Routes, "cart/contact", {
				email: "shopper@example.com",
				billingAddress: address(country),
				shippingAddress: address(country),
			}),
		cart: (path: string, input?: Record<string, unknown>, method?: string) =>
			call(cartRoutes as Routes, path, input, method),
		createSession: () => call(checkoutRoutes as Routes, "checkout/create-session"),
		createIntent: () => call(checkoutRoutes as Routes, "checkout/create-intent"),
		reserved: () =>
			[...kvStore.keys()].filter((key) => key.startsWith("draft:") || key.startsWith("lock:")),
	};
}

/** A KE zone with a 500 courier and free delivery from 2,000.00. */
function platformShipsToKenya(getCol: ReturnType<typeof makeRouteContext>["getCol"]) {
	getCol("shipping_zones").set("ke", { name: "Kenya", order: 0, locations: [{ country: "KE" }] });
	getCol("shipping_methods").set("courier", {
		title: "Courier",
		enabled: true,
		zoneId: "ke",
		config: { type: "flat_rate", amount: kes(500) },
	});
	getCol("shipping_methods").set("free", {
		title: "Free delivery",
		enabled: true,
		zoneId: "ke",
		config: { type: "free_shipping", minimumAmount: kes(200_000) },
	});
}

describe("a vendor's shipping fee in the cart", () => {
	it("is added once the ship-to country is known, and taxed like other shipping", async () => {
		const s = store(
			{ ...MOCK, "settings:flatTaxRatePercent": 10, "settings:taxAppliesToShipping": true },
			[vendor("v1", toKenya(300))],
		);
		const added = await s.add("prod_ticket:v1");
		expect(added.status).toBe(200);
		expect(added.body.cart.shippingTotal.amount).toBe(0);

		const { cart } = (await s.shipTo("KE")).body as { cart: CartState };

		expect(cart.vendorShipping).toEqual([
			{ vendorId: "v1", vendorName: "Vendor v1", amount: kes(300) },
		]);
		expect(cart.unshippableLineIds).toBeUndefined();
		expect(cart.shippingTotal.amount).toBe(300);
		expect(cart.taxTotal.amount).toBe(15_030);
		expect(cart.total.amount).toBe(PRICE + 300 + 15_030);
	});

	it("is one fee per vendor whatever the quantity, and follows the cart's lines", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);
		await s.add("prod_ticket:v1");
		await s.shipTo("KE");

		const two = (await s.add("prod_ticket:v1")).body.cart as CartState;
		expect(two.items[0]?.quantity).toBe(2);
		expect(two.shippingTotal.amount).toBe(300);

		const lineId = two.items[0]!.lineId;
		const emptied = (await s.cart(`cart/item?lineId=${lineId}`, {}, "DELETE")).body
			.cart as CartState;
		expect(emptied.vendorShipping).toBeUndefined();
		expect(emptied.shippingTotal.amount).toBe(0);
	});

	it("is set by cart/shipping-location too", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);
		await s.add("prod_ticket:v1");

		const located = await s.cart("cart/shipping-location", { country: "ke" });

		expect(located.body.cart.shippingTotal.amount).toBe(300);
	});

	it("is not charged for a vendor's digital items, even with no rules", async () => {
		const s = store(MOCK, [vendor("v1")]);
		s.digital.add("prod_ticket:v1");
		expect((await s.add("prod_ticket:v1")).status).toBe(200);

		const { cart } = (await s.shipTo("KE")).body as { cart: CartState };
		expect(cart.vendorShipping).toBeUndefined();
		expect(cart.unshippableLineIds).toBeUndefined();
		expect(cart.shippingTotal.amount).toBe(0);

		expect((await s.createSession()).status).toBe(200);
		expect(s.seen[0]?.amount).toBe(PRICE);
	});
});

describe("a cart from two vendors and the platform", () => {
	it("charges three shipping amounts and records the vendors' on the order", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300)), vendor("v2", toKenya(400))]);
		platformShipsToKenya(s.getCol);
		await s.add("prod_ticket:v1");
		await s.add("prod_ticket:v2");
		await s.add("prod_ticket");
		await s.shipTo("KE");

		// The whole cart is over the free-delivery threshold; the platform's own line is not.
		const methods = await s.cart("cart/shipping-methods");
		expect(methods.body.required).toBe(true);
		expect(methods.body.options.map((o: { methodId: string }) => o.methodId)).toEqual(["courier"]);

		// The platform's method is still the shopper's to choose.
		const unchosen = await s.createSession();
		expect(unchosen.status).toBe(409);
		expect(unchosen.body.code).toBe("shipping_selection_required");

		const picked = (await s.cart("cart/shipping-method", { methodId: "courier" })).body
			.cart as CartState;
		const vendorShipping = [
			{ vendorId: "v1", vendorName: "Vendor v1", amount: kes(300) },
			{ vendorId: "v2", vendorName: "Vendor v2", amount: kes(400) },
		];
		expect(picked.vendorShipping).toEqual(vendorShipping);
		expect(picked.shippingTotal.amount).toBe(1200);

		const session = await s.createSession();
		expect(session.status).toBe(200);
		expect(s.seen).toHaveLength(1);
		expect(s.seen[0]?.amount).toBe(3 * PRICE + 1200);

		const paid = await deliverWebhook(
			s.ctx,
			JSON.stringify({
				id: "evt_three_sellers",
				type: "charge.succeeded",
				orderDraftId: session.body.orderDraftId,
				paymentReference: "pay_three_sellers",
				checkoutReference: `mock_ref_${session.body.orderDraftId}`,
				amount: 3 * PRICE + 1200,
				currency: "KES",
			}),
			{ "x-mock-signature": "signed" },
		);
		expect(paid.status).toBe(200);
		const [order] = [...s.getCol("orders").values()] as unknown as Order[];
		expect(order?.shippingTotal.amount).toBe(1200);
		expect(order?.shippingMethodId).toBe("courier");
		expect(order?.vendorShipping).toEqual(vendorShipping);
	});

	it("drops the platform's method when its own line leaves the cart", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);
		platformShipsToKenya(s.getCol);
		await s.add("prod_ticket:v1");
		const withPlatform = (await s.add("prod_ticket")).body.cart as CartState;
		await s.shipTo("KE");
		await s.cart("cart/shipping-method", { methodId: "courier" });
		const platformLine = withPlatform.items.find((line) => !line.vendorId)!.lineId;

		const vendorOnly = (await s.cart(`cart/item?lineId=${platformLine}`, {}, "DELETE")).body
			.cart as CartState;

		expect(vendorOnly.shippingMethod).toBeUndefined();
		expect(vendorOnly.shippingTotal.amount).toBe(300);
	});
});

describe("a cart of one vendor's physical items", () => {
	it("checks out without a platform shipping method", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);
		// The platform ships to Kenya too, but none of these lines are its own.
		platformShipsToKenya(s.getCol);
		await s.add("prod_ticket:v1");
		await s.shipTo("KE");

		expect((await s.cart("cart/shipping-methods")).body).toEqual({ options: [], required: false });
		const picked = (await s.cart("cart/shipping-method", { methodId: "courier" })).body.cart;
		expect(picked.shippingMethod).toBeUndefined();
		expect(picked.shippingTotal.amount).toBe(300);

		const session = await s.createSession();
		expect(session.status).toBe(200);
		expect(s.seen[0]?.amount).toBe(PRICE + 300);
		expect(s.seen[0]?.shippingOptions).toEqual([
			{ label: "Shipping", amount: 300, currency: "kes" },
		]);
	});

	it("is not charged a shipping method left over from items no longer in the cart", async () => {
		const s = store(MOCK, [vendor("v1")]);
		platformShipsToKenya(s.getCol);
		s.digital.add("prod_ticket:v1");
		await s.add("prod_ticket:v1");
		await s.shipTo("KE");
		// As if the shopper had picked the courier for a physical item, then removed it.
		const cart = (await s.ctx.kv.get<CartState>("cart:s1")) as CartState;
		await s.ctx.kv.set("cart:s1", {
			...cart,
			shippingMethod: { id: "courier", label: "Courier", amount: { amount: 500, currency: "KES" } },
		});

		const session = await s.createSession();

		expect(session.status).toBe(200);
		expect(s.seen[0]?.amount).toBe(PRICE);
		expect(s.seen[0]?.shippingOptions ?? []).toEqual([]);
	});

	it("cannot reach payment with a blank ship-to country, on either checkout route", async () => {
		for (const country of ["", "  "]) {
			resetPaymentProviders();
			const hosted = store(MOCK, [vendor("v1", toKenya(300))]);
			await hosted.add("prod_ticket:v1");
			await hosted.shipTo(country);
			const session = await hosted.createSession();
			expect(session.status).toBe(409);
			expect(session.body.code).toBe("shipping_location_required");
			expect(hosted.seen).toEqual([]);
			expect(hosted.reserved()).toEqual([]);

			// The harness throws on outbound HTTP, so reaching Stripe fails the test.
			resetPaymentProviders();
			const embedded = store(CONNECT, [vendor("v1", toKenya(300))]);
			await embedded.add("prod_ticket:v1");
			await embedded.shipTo(country);
			const intent = await embedded.createIntent();
			expect(intent.status).toBe(409);
			expect(intent.body.code).toBe("shipping_location_required");
			expect(embedded.reserved()).toEqual([]);
		}
	});

	it("pays the fee through a Stripe PaymentIntent", async () => {
		const bodies: string[] = [];
		const s = store(CONNECT, [vendor("v1", toKenya(300))], async (_url, init) => {
			bodies.push(decodeURIComponent(String(init?.body)));
			return Response.json({ id: "pi_1", client_secret: "pi_1_secret" });
		});
		await s.add("prod_ticket:v1");
		await s.shipTo("KE");

		const intent = await s.createIntent();

		expect(intent.status).toBe(200);
		expect(intent.body.total.amount).toBe(PRICE + 300);
		expect(bodies[0]).toContain(`amount=${PRICE + 300}&`);
	});

	it("pays the fee through Stripe's hosted checkout as the session's shipping", async () => {
		const bodies: string[] = [];
		const s = store(CONNECT, [vendor("v1", toKenya(300))], async (_url, init) => {
			bodies.push(decodeURIComponent(String(init?.body)));
			return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" });
		});
		await s.add("prod_ticket:v1");
		await s.shipTo("KE");

		const session = await s.createSession();

		expect(session.status).toBe(200);
		expect(bodies[0]).toContain(
			"shipping_options[0][shipping_rate_data][fixed_amount][amount]=300",
		);
		expect(bodies[0]).not.toContain("shipping_options[1]");
	});

	it("is charged the vendor's current fee, not the one stored on the cart", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);
		await s.add("prod_ticket:v1");
		await s.shipTo("KE");
		s.getCol("vendors").set("v1", vendor("v1", toKenya(900)) as never);

		const changed = await s.createSession();
		expect(changed.status).toBe(409);
		expect(changed.body.code).toBe("cart_totals_changed");
		expect(changed.body.cart.shippingTotal.amount).toBe(900);
		expect(s.seen).toHaveLength(0);
		expect(s.reserved()).toEqual([]);

		expect((await s.createSession()).status).toBe(200);
		expect(s.seen[0]?.amount).toBe(PRICE + 900);
	});

	it("ignores a fee edited on the stored cart", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);
		await s.add("prod_ticket:v1");
		const { cart } = (await s.shipTo("KE")).body as { cart: CartState };
		await s.ctx.kv.set("cart:s1", {
			...cart,
			vendorShipping: [],
			shippingTotal: kes(0),
			total: kes(PRICE),
		});

		const changed = await s.createSession();

		expect(changed.status).toBe(409);
		expect(changed.body.code).toBe("cart_totals_changed");
		expect(changed.body.cart.total.amount).toBe(PRICE + 300);
		expect(s.seen).toHaveLength(0);
	});
});

describe("a vendor who does not ship to the shopper", () => {
	const elsewhere: VendorShippingRule[] = [{ countries: ["UG"], fee: { KES: 300 } }];

	it("has their lines marked on the cart and refused by hosted checkout", async () => {
		const s = store(MOCK, [vendor("v1", elsewhere)]);
		platformShipsToKenya(s.getCol);
		const vendorLine = ((await s.add("prod_ticket:v1")).body.cart as CartState).items[0]!.lineId;
		await s.add("prod_ticket");

		const { cart } = (await s.shipTo("KE")).body as { cart: CartState };
		expect(cart.unshippableLineIds).toEqual([vendorLine]);
		expect(cart.vendorShipping).toBeUndefined();

		const refused = await s.createSession();
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("vendor_does_not_ship");
		expect(refused.body.lineIds).toEqual([vendorLine]);
		expect(s.seen).toHaveLength(0);
		expect(s.reserved()).toEqual([]);

		// Once the line is gone the rest of the cart can be bought.
		await s.cart(`cart/item?lineId=${vendorLine}`, {}, "DELETE");
		await s.cart("cart/shipping-method", { methodId: "courier" });
		expect((await s.createSession()).status).toBe(200);
	});

	it("is refused by embedded checkout before anything is reserved or charged", async () => {
		// The harness throws on any outbound HTTP, so reaching Stripe fails the test.
		const s = store({ ...CONNECT, "settings:checkoutMode": "embedded" }, [vendor("v1", elsewhere)]);
		const vendorLine = ((await s.add("prod_ticket:v1")).body.cart as CartState).items[0]!.lineId;
		await s.shipTo("KE");

		const refused = await s.createIntent();

		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("vendor_does_not_ship");
		expect(refused.body.lineIds).toEqual([vendorLine]);
		expect(s.reserved()).toEqual([]);
	});

	it("covers a rule that has no fee in the cart's currency", async () => {
		const s = store(MOCK, [vendor("v1", [{ countries: ["KE"], fee: { USD: 500 } }])]);
		const vendorLine = ((await s.add("prod_ticket:v1")).body.cart as CartState).items[0]!.lineId;

		const { cart } = (await s.shipTo("KE")).body as { cart: CartState };
		expect(cart.unshippableLineIds).toEqual([vendorLine]);
		expect(cart.shippingTotal.amount).toBe(0);

		const refused = await s.createSession();
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("vendor_does_not_ship");
		expect(s.seen).toHaveLength(0);
	});
});

describe("adding a physical product to the cart", () => {
	it("is refused while its vendor has no shipping rules", async () => {
		const s = store(MOCK, [vendor("v1")]);

		const refused = await s.add("prod_ticket:v1");
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("seller_unavailable");

		s.getCol("vendors").set("v1", vendor("v1", []) as never);
		expect((await s.add("prod_ticket:v1")).status).toBe(409);

		s.getCol("vendors").set("v1", vendor("v1", toKenya(300)) as never);
		expect((await s.add("prod_ticket:v1")).status).toBe(200);
	});

	it("is refused at checkout when the vendor's rules were removed after it went in", async () => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);
		await s.add("prod_ticket:v1");
		await s.shipTo("KE");
		s.getCol("vendors").set("v1", vendor("v1") as never);

		const refused = await s.createSession();

		expect(refused.status).toBe(409);
		expect(JSON.stringify(refused.body)).toContain("seller unavailable");
		expect(s.seen).toHaveLength(0);
	});
});

describe("a Stripe store with Connect off", () => {
	it("ships vendor products itself, as before", async () => {
		const s = store(STRIPE, [vendor("v1", toKenya(300)), vendor("v2")]);
		platformShipsToKenya(s.getCol);
		expect((await s.add("prod_ticket:v1")).status).toBe(200);
		// No rules at all, and still sold: the platform is the seller.
		expect((await s.add("prod_ticket:v2")).status).toBe(200);

		const { cart } = (await s.shipTo("KE")).body as { cart: CartState };
		expect(cart.vendorShipping).toBeUndefined();
		expect(cart.unshippableLineIds).toBeUndefined();
		expect(cart.shippingTotal.amount).toBe(0);

		// Every line counts towards the platform's rates, so the cart is over the threshold.
		const methods = await s.cart("cart/shipping-methods");
		expect(methods.body.required).toBe(true);
		expect(methods.body.options.map((o: { methodId: string }) => o.methodId)).toEqual([
			"courier",
			"free",
		]);
		expect((await s.cart("cart/delivery", {}, "GET")).body.destinations).toEqual([
			{ country: "KE", anyRegion: true, regions: [], excludedRegions: [] },
		]);

		const unchosen = await s.createSession();
		expect(unchosen.status).toBe(409);
		expect(unchosen.body.code).toBe("shipping_selection_required");

		const picked = (await s.cart("cart/shipping-method", { methodId: "courier" })).body
			.cart as CartState;
		expect(picked.shippingTotal.amount).toBe(500);
		expect(picked.vendorShipping).toBeUndefined();
	});
});

describe("cart/delivery", () => {
	const v1 = vendor("v1", [
		{ countries: ["KE", "UG"], fee: { KES: 300 } },
		{ countries: ["RW"], fee: { USD: 5 } },
	]);
	const v2 = vendor("v2", [{ countries: ["KE", "TZ", "RW"], fee: { KES: 400 } }]);
	const destinations = async (s: ReturnType<typeof store>) =>
		(await s.cart("cart/delivery", {}, "GET")).body.destinations.map(
			(d: { country: string }) => d.country,
		);

	it("offers the countries every vendor in the cart ships to in its currency", async () => {
		const s = store(MOCK, [v1, v2]);
		await s.add("prod_ticket:v1");
		expect(await destinations(s)).toEqual(["KE", "UG"]);

		await s.add("prod_ticket:v2");
		expect((await s.cart("cart/delivery", {}, "GET")).body).toEqual({
			digitalOnly: false,
			destinations: [{ country: "KE", anyRegion: true, regions: [], excludedRegions: [] }],
		});
	});

	it("also needs the platform to ship there when the cart has its own lines", async () => {
		const s = store(MOCK, [v1]);
		platformShipsToKenya(s.getCol);
		s.getCol("shipping_zones").set("tz", {
			name: "Tanzania",
			order: 1,
			locations: [{ country: "TZ" }],
		});
		s.getCol("shipping_methods").set("tz-courier", {
			title: "Courier",
			enabled: true,
			zoneId: "tz",
			config: { type: "flat_rate", amount: kes(900) },
		});
		await s.add("prod_ticket");
		expect(await destinations(s)).toEqual(["KE", "TZ"]);

		await s.add("prod_ticket:v1");
		expect(await destinations(s)).toEqual(["KE"]);
	});
});

describe("a vendor's shipping rules", () => {
	async function patch(
		s: ReturnType<typeof store>,
		shippingRules: unknown,
		user: typeof ADMIN_USER = ADMIN_USER,
	) {
		const res = (await adminApiRoutes["admin/vendors/item"]!.handler(
			{
				request: new Request("http://test/admin/vendors/item?id=v1", { method: "PATCH" }),
				input: { shippingRules },
				user,
			} as unknown as RouteContext,
			s.ctx,
		)) as Response;
		return { status: res.status, body: (await res.json()) as { error?: string } };
	}
	const stored = (s: ReturnType<typeof store>) =>
		(s.getCol("vendors").get("v1") as unknown as Vendor).shippingRules;

	it("are replaced as a whole list by an admin, and cleared with an empty one", async () => {
		const s = store(MOCK, [vendor("v1")]);
		const rules = [
			{ countries: ["KE", "UG"], fee: { KES: 300, USD: 0 } },
			{ countries: ["TZ"], fee: { KES: 900 } },
		];

		expect((await patch(s, rules)).status).toBe(200);
		expect(stored(s)).toEqual(rules);

		expect((await patch(s, [{ countries: ["KE"], fee: { KES: 100 } }])).status).toBe(200);
		expect(stored(s)).toEqual([{ countries: ["KE"], fee: { KES: 100 } }]);

		expect((await patch(s, [])).status).toBe(200);
		expect(stored(s)).toEqual([]);
	});

	it("cannot be written by an editor", async () => {
		const s = store(MOCK, [vendor("v1")]);

		expect((await patch(s, toKenya(300), EDITOR_USER)).status).toBe(403);
		expect(stored(s)).toBeUndefined();
	});

	it.each([
		["a list", { countries: ["KE"], fee: { KES: 1 } }, "must be a list"],
		["a country list", [{ fee: { KES: 1 } }], "at least one country"],
		["an empty country list", [{ countries: [], fee: { KES: 1 } }], "at least one country"],
		["a lower-case country", [{ countries: ["ke"], fee: { KES: 1 } }], '"ke"'],
		["a three-letter country", [{ countries: ["KEN"], fee: { KES: 1 } }], '"KEN"'],
		[
			"a country in two rules",
			[
				{ countries: ["KE", "UG"], fee: { KES: 1 } },
				{ countries: ["UG"], fee: { KES: 2 } },
			],
			"UG is listed more than once",
		],
		[
			"a country twice in one rule",
			[{ countries: ["KE", "KE"], fee: { KES: 1 } }],
			"KE is listed more than once",
		],
		["no fee", [{ countries: ["KE"], fee: {} }], "at least one fee"],
		["a missing fee map", [{ countries: ["KE"] }], "at least one fee"],
		["a negative fee", [{ countries: ["KE"], fee: { KES: -1 } }], "whole number"],
		["a fractional fee", [{ countries: ["KE"], fee: { KES: 1.5 } }], "whole number"],
		["a fee that is not a number", [{ countries: ["KE"], fee: { KES: "300" } }], "whole number"],
		[
			"a currency the store has not enabled",
			[{ countries: ["KE"], fee: { EUR: 1 } }],
			"EUR is not one of",
		],
	])("are refused with %s", async (_what, rules, message) => {
		const s = store(MOCK, [vendor("v1", toKenya(300))]);

		const res = await patch(s, rules);

		expect(res.status).toBe(400);
		expect(res.body.error).toContain(message);
		expect(stored(s)).toEqual(toKenya(300));
	});
});
