import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import type { RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import { cartRoutes } from "../src/routes/cart";
import { vendorSettingsRoutes } from "../src/routes/vendor-settings";
import { ROUTES } from "../src/sandbox-entry";
import type { CartState, Coupon, Vendor } from "../src/types";
import { ADMIN_USER, EDITOR_USER, makeRouteContext } from "./helpers/route-harness";

afterEach(() => {
	resetPaymentProviders();
	setSystemTime();
});

const MOCK = {
	"settings:paymentProvider": "mock",
	"settings:mockSecretKey": "mock-secret-key",
	"settings:mockWebhookSecret": "test-secret",
};
const CONNECT = { "settings:stripeSecretKey": "sk_test_x", "settings:connectEnabled": true };
const PRICE = 150_000;
const PAYS_IN = async () => ["KE", "NG"];
const UNREACHABLE = async (): Promise<string[]> => {
	throw new Error("401 for key sk_live_secret");
};
const DAY = 86_400_000;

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
function vendor(id: string, shipping: number, overrides: Partial<Vendor> = {}): Vendor {
	return {
		id,
		name: `Vendor ${id}`,
		email: `${id}@example.com`,
		onboardingStatus: "active",
		payoutCountry: "KE",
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
		...overrides,
	};
}

/** A vendor the store has added but who has no payout account anywhere yet. */
const newcomer = (id: string, overrides: Partial<Vendor> = {}) =>
	vendor(id, 300, {
		onboardingStatus: "pending",
		payoutCountry: undefined,
		detailsSubmitted: false,
		chargesEnabled: false,
		payoutsEnabled: false,
		stripeAccountId: undefined,
		paymentAccounts: undefined,
		...overrides,
	});

const coupon = (code: string, vendorId?: string): Coupon =>
	({
		code,
		discountType: "percent_cart",
		discountValue: 10,
		status: "active",
		excludeSaleItems: false,
		usageCount: 0,
		individualUse: false,
		...(vendorId ? { vendorId } : {}),
	}) as Coupon;

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;
type Mail = { to: string; subject: string; text: string; html: string };

/**
 * A store with vendors v1 and v2, each owning one coupon, and one coupon of
 * the store's own. The ticket is physical: `prod_ticket:<vendorId>` is that
 * vendor's.
 */
function store(
	kv: Record<string, unknown> = MOCK,
	options: {
		/** What the provider says about where it pays vendors; unset, it cannot say. */
		payoutCountries?: () => Promise<string[]>;
		fetchImpl?: Parameters<typeof makeRouteContext>[1];
		vendors?: Vendor[];
	} = {},
) {
	registerPaymentProvider({
		...createMockPaymentProvider(),
		capabilities: { splits: true, coupons: true },
		...(options.payoutCountries ? { listPayoutCountries: options.payoutCountries } : {}),
	});
	const harness = makeRouteContext(
		{ "settings:defaultCurrency": "KES", "settings:connectPlatformFeePercent": 10, ...kv },
		options.fetchImpl,
	);
	const { ctx, getCol } = harness;
	const mail: Mail[] = [];
	Object.assign(ctx, {
		email: {
			async send(message: Mail) {
				mail.push(message);
			},
		},
	});
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return product && { ...product, data: { ...product.data, is_virtual: false } };
	};
	for (const v of options.vendors ?? [vendor("v1", 300), vendor("v2", 400)]) {
		getCol("vendors").set(v.id, v);
	}
	getCol("coupons").set("V1TEN", coupon("V1TEN", "v1"));
	getCol("coupons").set("V2SECRET", coupon("V2SECRET", "v2"));
	getCol("coupons").set("STORE10", coupon("STORE10"));

	const call = async (
		routes: Routes,
		path: string,
		init: { input?: unknown; method?: string; headers?: Record<string, string>; user?: unknown },
	) => {
		const res = (await routes[path.split("?")[0]!]!.handler(
			{
				...ctx,
				input: init.input,
				user: init.user,
				request: new Request(`https://shop.example/${path}`, {
					method: init.method ?? "POST",
					headers: init.headers,
				}),
			} as RouteContext,
			ctx as never,
		)) as Response;
		// biome-ignore lint/suspicious/noExplicitAny: route bodies are read loosely in assertions
		return { status: res.status, body: (await res.json()) as any };
	};
	const admin = (path: string, input: unknown, user?: unknown, method = "POST") =>
		call(adminApiRoutes as unknown as Routes, path, { input, user, method });
	return {
		...harness,
		mail,
		admin,
		/** A vendor route as the browser calls it: no user, the token in a header. */
		as: (token: string | undefined, path: string, input: unknown, method = "POST") =>
			call(vendorSettingsRoutes as unknown as Routes, path, {
				input,
				method,
				headers: token === undefined ? {} : { "X-Vendor-Token": token },
			}),
		/** The operator sends `vendorId` a link; returns the token it carries. */
		link: async (vendorId: string) => {
			const res = await admin("admin/vendors/settings-link", { vendorId }, ADMIN_USER);
			expect(res.status).toBe(200);
			return String(res.body.url).split("#token=")[1] as string;
		},
		cart: (path: string, input?: Record<string, unknown>, method = "POST") =>
			call(cartRoutes as Routes, path, {
				input: input ?? {},
				method,
				headers: { Cookie: "dashcommerce_sid=s1" },
			}),
		/** Everything a vendor route could change. */
		state: () =>
			JSON.stringify([[...getCol("vendors").entries()], [...getCol("coupons").entries()]]),
	};
}

/** Every vendor route with a body it would accept from a valid token. */
const VENDOR_ROUTES: Array<[path: string, method: string, input: Record<string, unknown>]> = [
	["vendor/settings", "GET", {}],
	["vendor/settings/shipping-rules", "POST", { shippingRules: [] }],
	["vendor/settings/coupons", "POST", { code: "FRESH", discountValue: 5 }],
	["vendor/settings/coupon-status", "POST", { id: "V1TEN", status: "inactive" }],
	["vendor/settings/payout-country", "POST", { payoutCountry: "KE" }],
	["vendor/settings/onboarding-link", "POST", {}],
];

/** `token` with the character at `index` swapped for another. */
function alter(token: string, index: number): string {
	const swapped = token[index] === "0" ? "1" : "0";
	return token.slice(0, index) + swapped + token.slice(index + 1);
}

describe("the vendor routes are public and take the token from a header", () => {
	it("are registered as public routes", () => {
		for (const [path] of VENDOR_ROUTES) {
			expect({ path, public: ROUTES[path]?.public }).toEqual({ path, public: true });
		}
	});

	it("ignore a token in the query string or the body", async () => {
		const s = store();
		const token = await s.link("v1");

		const query = await s.as(undefined, `vendor/settings?token=${token}`, {}, "GET");
		const body = await s.as(undefined, "vendor/settings/shipping-rules", {
			token,
			shippingRules: [],
		});

		expect(query.status).toBe(401);
		expect(body.status).toBe(401);
	});
});

describe("a vendor route refuses anything but that vendor's current link", () => {
	for (const [provider, kv] of [
		["a split provider", MOCK],
		["Stripe Connect", CONNECT],
	] as const) {
		for (const [path, method, input] of VENDOR_ROUTES) {
			it(`${method} ${path} on ${provider}: every bad token gets the same 401 and changes nothing`, async () => {
				// Any outbound request would be a bug: the harness throws on fetch.
				const s = store(kv, { vendors: [vendor("v1", 300), vendor("v2", 400), vendor("v3", 500)] });
				const superseded = await s.link("v1");
				const current = await s.link("v1");
				const suspended = await s.link("v2");
				const v2 = s.getCol("vendors").get("v2") as unknown as Vendor;
				s.getCol("vendors").set("v2", { ...v2, suspended: true } as never);
				const deleted = await s.link("v3");
				s.getCol("vendors").delete("v3");
				s.mail.length = 0;
				const before = s.state();

				const refusals = [];
				for (const token of [
					undefined,
					"",
					"garbage",
					"v1.x.9999999999999.00",
					alter(current, 0),
					alter(current, current.length - 1),
					`${current}.`,
					current.toUpperCase(),
					// The same signature bytes, written in upper-case hex.
					current.slice(0, -64) + current.slice(-64).toUpperCase(),
					superseded,
					suspended,
					deleted,
				]) {
					refusals.push(await s.as(token, path, input, method));
				}
				setSystemTime(new Date(Date.now() + 7 * DAY + 1000));
				refusals.push(await s.as(current, path, input, method));

				for (const refusal of refusals) {
					expect(refusal.status).toBe(401);
					expect(refusal.body).toEqual(refusals[0]!.body);
				}
				expect(s.state()).toBe(before);
				expect(s.mail).toEqual([]);
			});
		}
	}

	it("refuses a token with any one character changed", async () => {
		const s = store();
		const token = await s.link("v1");
		const ok = await s.as(token, "vendor/settings", {}, "GET");
		expect(ok.status).toBe(200);

		for (let index = 0; index < token.length; index += 1) {
			const res = await s.as(alter(token, index), "vendor/settings", {}, "GET");
			expect({ index, status: res.status }).toEqual({ index, status: 401 });
		}
	});

	it("accepts the link until it is seven days old", async () => {
		const s = store();
		const token = await s.link("v1");

		setSystemTime(new Date(Date.now() + 7 * DAY - 60_000));

		expect((await s.as(token, "vendor/settings", {}, "GET")).status).toBe(200);
	});

	it("lets a vendor back in with the same link once they are unsuspended", async () => {
		const s = store();
		const token = await s.link("v1");
		const v1 = s.getCol("vendors").get("v1") as unknown as Vendor;

		s.getCol("vendors").set("v1", { ...v1, suspended: true } as never);
		expect((await s.as(token, "vendor/settings", {}, "GET")).status).toBe(401);
		s.getCol("vendors").set("v1", { ...v1, suspended: false } as never);

		expect((await s.as(token, "vendor/settings", {}, "GET")).status).toBe(200);
	});

	it("does not accept one vendor's signature for another vendor", async () => {
		const s = store();
		const [, nonce, exp, signature] = (await s.link("v1")).split(".");
		const [, v2Nonce] = (await s.link("v2")).split(".");

		const forged = await s.as(`v2.${v2Nonce}.${exp}.${signature}`, "vendor/settings", {}, "GET");
		const swapped = await s.as(`v2.${nonce}.${exp}.${signature}`, "vendor/settings", {}, "GET");

		expect(forged.status).toBe(401);
		expect(swapped.status).toBe(401);
	});
});

describe("a store that is not a marketplace", () => {
	/** Stripe with Connect off: the platform sells everything itself. */
	const notAMarketplace = (s: ReturnType<typeof store>) =>
		s.ctx.kv.set("settings:paymentProvider", "stripe");

	it("refuses every vendor route, even for a link issued while it was one", async () => {
		const s = store();
		const token = await s.link("v1");
		await notAMarketplace(s);
		const before = s.state();

		const refusals = [];
		for (const [path, method, input] of VENDOR_ROUTES) {
			refusals.push(await s.as(token, path, input, method));
		}

		expect(refusals.map((r) => r.status)).toEqual(VENDOR_ROUTES.map(() => 401));
		expect(new Set(refusals.map((r) => JSON.stringify(r.body))).size).toBe(1);
		expect(s.state()).toBe(before);
	});

	it("does not take a vendor's coupon, even on that vendor's own items", async () => {
		const s = store();
		await notAMarketplace(s);
		await s.cart("cart/items", { productId: "prod_ticket:v1" });

		const applied = await s.cart("cart/coupon", { code: "V1TEN" });

		expect(applied.status).not.toBe(200);
		const { cart } = (await s.cart("cart", {}, "GET")).body;
		expect(cart.coupons).toEqual([]);
		expect(cart.discountTotal.amount).toBe(0);
	});

	it("drops a vendor's coupon that was applied while it was a marketplace", async () => {
		const s = store();
		await s.cart("cart/items", { productId: "prod_ticket:v1" });
		expect((await s.cart("cart/coupon", { code: "V1TEN" })).status).toBe(200);
		await notAMarketplace(s);

		// Any change to the lines refreshes the coupons.
		const { cart } = (await s.cart("cart/items", { productId: "prod_ticket" })).body;

		expect(cart.coupons).toEqual([]);
		expect(cart.discountTotal.amount).toBe(0);
	});
});

describe("GET vendor/settings", () => {
	it("returns the vendor's own settings and nothing that identifies an account or another vendor", async () => {
		const s = store(MOCK, { payoutCountries: PAYS_IN });
		const token = await s.link("v1");

		const res = await s.as(token, "vendor/settings?vendorId=v2&id=v2", { vendorId: "v2" }, "GET");

		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			name: "Vendor v1",
			payoutCountry: "KE",
			hasPayoutAccount: true,
			sellBlock: null,
			shippingRules: [{ countries: ["KE"], fee: { KES: 300 } }],
			coupons: [{ ...coupon("V1TEN", "v1"), id: "V1TEN" }],
			currencies: ["KES"],
			payoutCountries: ["KE", "NG"],
		});
		const text = JSON.stringify(res.body);
		for (const secret of [
			"Vendor v2",
			"v2@example.com",
			"V2SECRET",
			"STORE10",
			"acct_v2",
			"RS_v2",
			"acct_v1",
			"RS_v1",
			"v1@example.com",
			"mock-secret-key",
			"test-secret",
			token.split(".")[1] as string,
		]) {
			expect(text).not.toContain(secret);
		}
	});

	it("says a vendor without a payout account has none, and why they cannot sell", async () => {
		const s = store(MOCK, { vendors: [newcomer("v1")] });

		const res = await s.as(await s.link("v1"), "vendor/settings", {}, "GET");

		expect(res.body.payoutCountry).toBeNull();
		expect(res.body.hasPayoutAccount).toBe(false);
		expect(res.body.sellBlock).toBe("no_payout_account");
		// The mock provider cannot say where it pays.
		expect(res.body.payoutCountries).toBeNull();
	});

	it("lists the store's enabled currencies", async () => {
		const s = store({ ...MOCK, "settings:enabledCurrencies": ["KES", "USD"] });

		const res = await s.as(await s.link("v1"), "vendor/settings", {}, "GET");

		expect(res.body.currencies).toEqual(["KES", "USD"]);
	});

	it("offers no countries when the provider cannot be reached", async () => {
		const s = store(MOCK, { payoutCountries: UNREACHABLE });

		const res = await s.as(await s.link("v1"), "vendor/settings", {}, "GET");

		expect(res.status).toBe(200);
		expect(res.body.payoutCountries).toEqual([]);
		expect(JSON.stringify(res.body)).not.toContain("sk_live_secret");
	});
});

describe("POST vendor/settings/shipping-rules", () => {
	it("replaces the vendor's rules, which then set their shipping at checkout", async () => {
		const s = store();
		const token = await s.link("v1");

		const saved = await s.as(token, "vendor/settings/shipping-rules", {
			shippingRules: [{ countries: ["KE", "UG"], fee: { KES: 700 } }],
		});

		expect(saved.status).toBe(200);
		expect(saved.body).toEqual({
			shippingRules: [{ countries: ["KE", "UG"], fee: { KES: 700 } }],
		});
		expect((await s.cart("cart/items", { productId: "prod_ticket:v1" })).status).toBe(200);
		const located = await s.cart("cart/contact", {
			email: "shopper@example.com",
			billingAddress: address,
			shippingAddress: address,
		});
		const cart = located.body.cart as CartState;
		expect(cart.vendorShipping).toEqual([
			{ vendorId: "v1", vendorName: "Vendor v1", amount: { currency: "KES", amount: 700 } },
		]);
		expect(cart.shippingTotal.amount).toBe(700);
	});

	it("changes only the token's vendor, whatever id the request carries", async () => {
		const s = store();
		const token = await s.link("v1");
		const v2 = s.getCol("vendors").get("v2");

		const saved = await s.as(token, "vendor/settings/shipping-rules?vendorId=v2&id=v2", {
			vendorId: "v2",
			id: "v2",
			shippingRules: [{ countries: ["UG"], fee: { KES: 1 } }],
		});

		expect(saved.status).toBe(200);
		expect(s.getCol("vendors").get("v2")).toEqual(v2);
		expect((s.getCol("vendors").get("v1") as unknown as Vendor).shippingRules).toEqual([
			{ countries: ["UG"], fee: { KES: 1 } },
		]);
	});

	it("changes nothing else on the vendor", async () => {
		const s = store();
		const token = await s.link("v1");
		const before = s.getCol("vendors").get("v1") as unknown as Vendor;

		await s.as(token, "vendor/settings/shipping-rules", {
			shippingRules: [],
			name: "Renamed",
			suspended: false,
			platformFeePercent: 0.01,
			stripeAccountId: "acct_mine",
			paymentAccounts: {},
			settingsLinkNonce: "x",
		});

		const after = s.getCol("vendors").get("v1") as unknown as Vendor;
		expect({ ...after, updatedAt: before.updatedAt }).toEqual({ ...before, shippingRules: [] });
	});

	it("refuses rules the admin route would refuse", async () => {
		const s = store();
		const token = await s.link("v1");
		const before = s.state();

		for (const shippingRules of [
			undefined,
			"KE",
			[{ countries: ["KE"], fee: { USD: 5 } }],
			[{ countries: ["ke"], fee: { KES: 5 } }],
			[{ countries: ["KE"], fee: { KES: -1 } }],
			[
				{ countries: ["KE"], fee: { KES: 1 } },
				{ countries: ["KE"], fee: { KES: 2 } },
			],
		]) {
			const res = await s.as(token, "vendor/settings/shipping-rules", { shippingRules });
			expect(res.status).toBe(400);
			expect(typeof res.body.error).toBe("string");
		}
		expect(s.state()).toBe(before);
	});

	it("keeps a suspension that lands while the rules are being saved", async () => {
		const s = store();
		const token = await s.link("v1");
		// The operator suspends the vendor between this request's read and its write.
		const storage = s.ctx.storage as unknown as Record<string, Record<string, unknown>>;
		let raced = false;
		Object.assign(s.ctx, {
			storage: new Proxy(storage, {
				get(target, name: string) {
					const collection = target[name] as {
						getVersioned(id: string): Promise<{ value: Vendor; revision: string } | null>;
						put(id: string, value: unknown): Promise<void>;
					};
					if (name !== "vendors") return collection;
					return {
						...collection,
						async getVersioned(id: string) {
							const snapshot = await collection.getVersioned(id);
							if (!raced && snapshot) {
								raced = true;
								await collection.put(id, { ...snapshot.value, suspended: true });
							}
							return snapshot;
						},
					};
				},
			}),
		});

		const res = await s.as(token, "vendor/settings/shipping-rules", { shippingRules: [] });

		expect(raced).toBe(true);
		expect(res.status).toBe(401);
		const v1 = s.getCol("vendors").get("v1") as unknown as Vendor;
		expect(v1.suspended).toBe(true);
		expect(v1.shippingRules).toEqual([{ countries: ["KE"], fee: { KES: 300 } }]);
	});
});

describe("every vendor write refuses a body that is not an object", () => {
	for (const [path] of VENDOR_ROUTES.filter(([, method]) => method === "POST")) {
		it(path, async () => {
			const s = store({ ...MOCK }, { vendors: [newcomer("v1")] });
			const token = await s.link("v1");
			const before = s.state();

			for (const input of [undefined, null, "text", 7, ["a"]]) {
				const res = await s.as(token, path, input);
				expect({ input, status: res.status }).toEqual({ input, status: 400 });
			}
			expect(s.state()).toBe(before);
		});
	}
});

describe("POST vendor/settings/coupons", () => {
	it("creates a coupon the vendor owns, which discounts only their lines", async () => {
		const s = store();
		const token = await s.link("v1");

		const created = await s.as(token, "vendor/settings/coupons?vendorId=v2", {
			code: "mine20",
			discountType: "percent_cart",
			discountValue: 20,
			vendorId: "v2",
			usageCount: 99,
			id: "V2SECRET",
		});

		expect(created.status).toBe(201);
		expect(created.body.coupon).toMatchObject({
			code: "MINE20",
			vendorId: "v1",
			discountType: "percent_cart",
			discountValue: 20,
			status: "active",
			usageCount: 0,
		});
		expect(created.body.coupon.id).not.toBe("V2SECRET");
		expect(s.getCol("coupons").get("V2SECRET")).toEqual(coupon("V2SECRET", "v2") as never);

		for (const productId of ["prod_ticket:v1", "prod_ticket:v2"]) {
			expect((await s.cart("cart/items", { productId })).status).toBe(200);
		}
		await s.cart("cart/contact", {
			email: "shopper@example.com",
			billingAddress: address,
			shippingAddress: address,
		});
		const applied = await s.cart("cart/coupon", { code: "MINE20" });
		expect(applied.status).toBe(200);
		const cart = applied.body.cart as CartState;
		const mine = cart.items.find((item) => item.vendorId === "v1")!;
		expect(cart.discountTotal.amount).toBe(PRICE * 0.2);
		expect(cart.coupons[0]?.lineDiscounts).toEqual({ [mine.lineId]: PRICE * 0.2 });
	});

	it("answers a code that is already taken, by anyone, with a 409", async () => {
		const s = store();
		const token = await s.link("v1");
		const before = s.state();

		for (const code of ["V2SECRET", "v2secret", "STORE10", "V1TEN"]) {
			const res = await s.as(token, "vendor/settings/coupons", { code, discountValue: 5 });
			expect({ code, status: res.status }).toEqual({ code, status: 409 });
			expect(res.body).toEqual({ error: "That coupon code is already taken. Choose another." });
		}
		expect(s.state()).toBe(before);
	});

	it("refuses a coupon the cart could not work out", async () => {
		const s = store();
		const token = await s.link("v1");
		const before = s.state();

		for (const input of [
			{},
			{ code: "" },
			{ code: "   " },
			{ code: 7 },
			{ code: { toUpperCase: "x" } },
			{ code: "A", discountType: "half_price" },
			{ code: "A", discountValue: -1 },
			{ code: "A", discountValue: "10" },
			{ code: "A", discountValue: 101 },
			{ code: "A", discountType: "fixed_cart", discountValue: 10.5 },
			{ code: "A", status: "deleted" },
			{ code: "A", description: { nested: true } },
			{ code: "A", currency: 7 },
			{ code: "A", startsAt: "soon" },
			{ code: "A", minAmount: 500 },
			{ code: "A", maxAmount: { amount: -5, currency: "KES" } },
			{ code: "A", includedProductIds: "prod_ticket" },
			{ code: "A", excludedProductIds: [7] },
			{ code: "A", usageLimit: -1 },
			{ code: "A", usageLimitPerCustomer: 1.5 },
			{ code: "A", individualUse: "yes" },
			{ code: "A", excludeSaleItems: 1 },
		]) {
			const res = await s.as(token, "vendor/settings/coupons", input);
			expect({ input, status: res.status }).toEqual({ input, status: 400 });
			expect(typeof res.body.error).toBe("string");
		}
		expect(s.state()).toBe(before);
	});

	it("checks a coupon the same way when an admin creates it", async () => {
		const s = store();

		const bad = await s.admin(
			"admin/coupons",
			{ code: "A", discountType: "half_price" },
			ADMIN_USER,
		);
		const good = await s.admin(
			"admin/coupons",
			{
				code: "SPRING",
				description: undefined,
				discountType: "fixed_cart",
				discountValue: 500,
				status: "active",
				excludeSaleItems: false,
				individualUse: false,
				vendorId: "",
				currency: "KES",
				startsAt: "2026-01-01T00:00:00.000Z",
				endsAt: "2027-01-01T23:59:59.999Z",
				usageLimit: 10,
			},
			EDITOR_USER,
		);

		expect(bad.status).toBe(400);
		expect(good.status).toBe(200);
	});
});

describe("POST vendor/settings/coupon-status", () => {
	it("switches the vendor's own coupon off and on, keeping the rest of it", async () => {
		const s = store();
		const token = await s.link("v1");
		const full = { ...coupon("V1TEN", "v1"), includedCategorySlugs: ["mugs"], usageCount: 3 };
		s.getCol("coupons").set("V1TEN", full as never);

		const off = await s.as(token, "vendor/settings/coupon-status", {
			id: "V1TEN",
			status: "inactive",
		});

		expect(off.status).toBe(200);
		expect(off.body.coupon).toMatchObject({ id: "V1TEN", code: "V1TEN", status: "inactive" });
		expect(s.getCol("coupons").get("V1TEN")).toMatchObject({ ...full, status: "inactive" });
		const on = await s.as(token, "vendor/settings/coupon-status", {
			id: "V1TEN",
			status: "active",
		});
		expect(on.body.coupon.status).toBe("active");
	});

	it("answers another seller's coupon exactly as one that does not exist", async () => {
		const s = store();
		const token = await s.link("v1");
		const before = s.state();

		const missing = await s.as(token, "vendor/settings/coupon-status", {
			id: "NOSUCH",
			status: "inactive",
		});
		for (const id of ["V2SECRET", "STORE10"]) {
			const res = await s.as(token, `vendor/settings/coupon-status?vendorId=v2`, {
				id,
				vendorId: "v2",
				status: "inactive",
			});
			expect(res.status).toBe(404);
			expect(res.body).toEqual(missing.body);
		}
		expect(missing.status).toBe(404);
		expect(s.state()).toBe(before);
	});

	it("refuses a status that is not active or inactive, and a missing id", async () => {
		const s = store();
		const token = await s.link("v1");

		for (const input of [
			{ id: "V1TEN", status: "deleted" },
			{ id: "V1TEN" },
			{ status: "inactive" },
			{ id: 7, status: "inactive" },
		]) {
			expect((await s.as(token, "vendor/settings/coupon-status", input)).status).toBe(400);
		}
		expect(s.getCol("coupons").get("V1TEN")).toEqual(coupon("V1TEN", "v1") as never);
	});
});

describe("POST vendor/settings/payout-country", () => {
	it("records a country the provider pays in, for a vendor without an account", async () => {
		const s = store(MOCK, {
			payoutCountries: PAYS_IN,
			vendors: [newcomer("v1"), newcomer("v2")],
		});
		const token = await s.link("v1");

		const res = await s.as(token, "vendor/settings/payout-country?vendorId=v2", {
			payoutCountry: "ng",
			vendorId: "v2",
		});

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ payoutCountry: "NG" });
		expect((s.getCol("vendors").get("v1") as unknown as Vendor).payoutCountry).toBe("NG");
		expect((s.getCol("vendors").get("v2") as unknown as Vendor).payoutCountry).toBeUndefined();
	});

	it("refuses a country the provider does not list", async () => {
		const s = store(MOCK, { payoutCountries: PAYS_IN, vendors: [newcomer("v1")] });
		const before = s.state();

		const res = await s.as(await s.link("v1"), "vendor/settings/payout-country", {
			payoutCountry: "GB",
		});

		expect(res.status).toBe(400);
		expect((s.getCol("vendors").get("v1") as unknown as Vendor).payoutCountry).toBeUndefined();
		expect(JSON.parse(s.state())[1]).toEqual(JSON.parse(before)[1]);
	});

	it("refuses a code that is not a country, and no country at all", async () => {
		const s = store(MOCK, { vendors: [newcomer("v1")] });
		const token = await s.link("v1");

		for (const payoutCountry of ["Kenya", "", 7, undefined]) {
			const res = await s.as(token, "vendor/settings/payout-country", { payoutCountry });
			expect(res.status).toBe(400);
		}
	});

	it("is refused once the vendor has a payout account", async () => {
		const s = store(MOCK, { payoutCountries: PAYS_IN });
		const token = await s.link("v1");
		const before = s.getCol("vendors").get("v1");

		for (const payoutCountry of ["NG", "KE"]) {
			const res = await s.as(token, "vendor/settings/payout-country", { payoutCountry });
			expect(res.status).toBe(409);
		}
		expect(s.getCol("vendors").get("v1")).toEqual(before);
	});

	it("is refused for a vendor with a Stripe account, whose country is Stripe's to say", async () => {
		const s = store(CONNECT, {
			vendors: [newcomer("v1", { stripeAccountId: "acct_v1", payoutCountry: "KE" })],
		});

		const res = await s.as(await s.link("v1"), "vendor/settings/payout-country", {
			payoutCountry: "GB",
		});

		expect(res.status).toBe(409);
		expect((s.getCol("vendors").get("v1") as unknown as Vendor).payoutCountry).toBe("KE");
	});

	it("does not pass the provider's own error text to the vendor", async () => {
		const s = store(MOCK, { payoutCountries: UNREACHABLE, vendors: [newcomer("v1")] });

		const res = await s.as(await s.link("v1"), "vendor/settings/payout-country", {
			payoutCountry: "KE",
		});

		expect(res.status).toBe(502);
		expect(JSON.stringify(res.body)).not.toContain("sk_live_secret");
	});
});

describe("POST vendor/settings/onboarding-link", () => {
	type Sent = { method: string; path: string; form: URLSearchParams; key: string | null };

	/** Stripe, answering the calls onboarding makes; `during` runs while an account is created. */
	function stripe(sent: Sent[], during: () => void = () => {}) {
		return async (url: string, init?: RequestInit) => {
			const path = new URL(url).pathname.replace("/v1", "");
			sent.push({
				method: init?.method ?? "GET",
				path,
				form: new URLSearchParams(String(init?.body ?? "")),
				key: new Headers(init?.headers).get("Idempotency-Key"),
			});
			if (path === "/country_specs") {
				return Response.json({ data: [{ id: "KE" }, { id: "GB" }], has_more: false });
			}
			if (path === "/account_links") {
				return Response.json({
					url: "https://connect.stripe.com/setup/e/1",
					expires_at: 1_800_000_000,
				});
			}
			during();
			return Response.json({
				id: path.split("/")[2] ?? "acct_new",
				details_submitted: false,
				charges_enabled: false,
			});
		};
	}

	it("gives a fresh link to a vendor whose Stripe account exists but whose country was never recorded", async () => {
		const sent: Sent[] = [];
		const s = store(CONNECT, {
			fetchImpl: stripe(sent),
			vendors: [newcomer("v1", { stripeAccountId: "acct_old" })],
		});
		const token = await s.link("v1");

		const res = await s.as(token, "vendor/settings/onboarding-link", {});

		expect(res.status).toBe(200);
		// The existing account is reused: none is created.
		expect(sent.some((call) => call.method === "POST" && call.path === "/accounts")).toBe(false);
		expect(sent.find((call) => call.path === "/account_links")?.form.get("account")).toBe(
			"acct_old",
		);
	});

	it("creates the Stripe account in the vendor's payout country and links back to this store", async () => {
		const sent: Sent[] = [];
		const s = store(CONNECT, {
			fetchImpl: stripe(sent),
			vendors: [newcomer("v1", { payoutCountry: "KE" }), newcomer("v2", { payoutCountry: "GB" })],
		});
		const token = await s.link("v1");
		s.mail.length = 0;

		const res = await s.as(token, "vendor/settings/onboarding-link?vendorId=v2", {
			vendorId: "v2",
			email: "attacker@evil.example",
			country: "GB",
			returnUrl: "https://evil.example/phish",
			refreshUrl: "https://evil.example/phish",
			platformFeePercent: 0,
		});

		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			url: "https://connect.stripe.com/setup/e/1",
			expiresAt: new Date(1_800_000_000_000).toISOString(),
		});
		const account = sent.find((call) => call.method === "POST" && call.path === "/accounts")!;
		expect(account.form.get("country")).toBe("KE");
		expect(account.form.get("email")).toBe("v1@example.com");
		expect(account.key).toBe("vendor-acct:v1");
		const link = sent.find((call) => call.path === "/account_links")!;
		expect(link.form.get("account")).toBe("acct_new");
		expect(link.form.get("return_url")).toBe("https://shop.example/vendor/settings");
		expect(link.form.get("refresh_url")).toBe("https://shop.example/vendor/settings");
		expect(sent.map((call) => call.form.toString()).join("&")).not.toContain("evil.example");
		const v1 = s.getCol("vendors").get("v1") as unknown as Vendor;
		expect(v1.stripeAccountId).toBe("acct_new");
		expect(v1.platformFeePercent).toBe(0);
		expect(s.getCol("vendors").get("v2")).toEqual(newcomer("v2", { payoutCountry: "GB" }) as never);
		// Stripe's link goes to the vendor's own address, never one from the request.
		expect(s.mail.map((message) => message.to)).toEqual(["v1@example.com"]);
		expect(JSON.stringify(res.body)).not.toContain("acct_");
	});

	it("reuses the Stripe account a vendor already has", async () => {
		const sent: Sent[] = [];
		const s = store(CONNECT, { fetchImpl: stripe(sent) });

		const res = await s.as(await s.link("v1"), "vendor/settings/onboarding-link", {});

		expect(res.status).toBe(200);
		expect(sent.map((call) => `${call.method} ${call.path}`)).toEqual([
			"GET /accounts/acct_v1",
			"POST /account_links",
		]);
	});

	it("needs a payout country first", async () => {
		const sent: Sent[] = [];
		const s = store(CONNECT, { fetchImpl: stripe(sent), vendors: [newcomer("v1")] });

		const res = await s.as(await s.link("v1"), "vendor/settings/onboarding-link", {
			country: "KE",
			payoutCountry: "KE",
		});

		expect(res.status).toBe(400);
		expect(sent.filter((call) => call.method === "POST")).toEqual([]);
	});

	it("refuses a payout country Stripe does not open accounts in", async () => {
		const sent: Sent[] = [];
		const s = store(CONNECT, {
			fetchImpl: stripe(sent),
			vendors: [newcomer("v1", { payoutCountry: "ZZ" })],
		});

		const res = await s.as(await s.link("v1"), "vendor/settings/onboarding-link", {});

		expect(res.status).toBe(400);
		expect(sent.filter((call) => call.method === "POST")).toEqual([]);
	});

	it("keeps a suspension and a new link that land while Stripe is answering", async () => {
		const sent: Sent[] = [];
		let s: ReturnType<typeof store>;
		const fetchImpl = stripe(sent, () => {
			const now = s.getCol("vendors").get("v1") as unknown as Vendor;
			s.getCol("vendors").set("v1", {
				...now,
				suspended: true,
				settingsLinkNonce: "rotated",
			} as never);
		});
		s = store(CONNECT, { fetchImpl, vendors: [newcomer("v1", { payoutCountry: "KE" })] });
		const token = await s.link("v1");

		await s.as(token, "vendor/settings/onboarding-link", {});

		const v1 = s.getCol("vendors").get("v1") as unknown as Vendor;
		expect(v1.suspended).toBe(true);
		expect(v1.settingsLinkNonce).toBe("rotated");
		expect(v1.stripeAccountId).toBe("acct_new");
		expect((await s.as(token, "vendor/settings", {}, "GET")).status).toBe(401);
	});

	it("answers 409 on a store whose provider is not Stripe: the store sets the account up", async () => {
		const s = store(MOCK, { vendors: [newcomer("v1", { payoutCountry: "KE" })] });
		const before = s.state();

		const res = await s.as(await s.link("v1"), "vendor/settings/onboarding-link", {});

		expect(res.status).toBe(409);
		expect(res.body.error).toContain("store sets up your payout account");
		expect(JSON.parse(s.state())[1]).toEqual(JSON.parse(before)[1]);
		expect((s.getCol("vendors").get("v1") as unknown as Vendor).stripeAccountId).toBeUndefined();
	});

	it("refuses the link on a Stripe store with Connect off, like every vendor route", async () => {
		const s = store(
			{ ...CONNECT, "settings:connectEnabled": false },
			{ vendors: [newcomer("v1", { payoutCountry: "KE" })] },
		);
		const token = await s.link("v1");

		expect((await s.as(token, "vendor/settings/onboarding-link", {})).status).toBe(401);
	});
});

describe("POST admin/vendors/settings-link", () => {
	it("is for Admins only", async () => {
		const s = store();
		const before = s.state();

		const editor = await s.admin("admin/vendors/settings-link", { vendorId: "v1" }, EDITOR_USER);
		const nobody = await s.admin("admin/vendors/settings-link", { vendorId: "v1" }, undefined);

		expect(editor.status).toBe(403);
		expect(nobody.status).toBe(403);
		expect(JSON.stringify([editor.body, nobody.body])).not.toContain("token");
		expect(s.state()).toBe(before);
		expect(s.mail).toEqual([]);
		expect(ROUTES["admin/vendors/settings-link"]?.public).toBeUndefined();
		expect(ROUTES["admin/vendors/settings-link"]?.permission).toBeUndefined();
	});

	it("returns a link with the token in the fragment, good for seven days", async () => {
		const s = store();
		const started = Date.now();

		const res = await s.admin("admin/vendors/settings-link", { vendorId: "v1" }, ADMIN_USER);

		expect(res.status).toBe(200);
		const url = new URL(res.body.url);
		expect(`${url.origin}${url.pathname}`).toBe("https://shop.example/vendor/settings");
		expect(url.search).toBe("");
		expect(url.hash).toMatch(/^#token=v1\.[0-9a-f]{32}\.\d+\.[0-9a-f]{64}$/);
		const expires = Date.parse(res.body.expiresAt);
		expect(expires).toBeGreaterThanOrEqual(started + 7 * DAY);
		expect(expires).toBeLessThanOrEqual(Date.now() + 7 * DAY);
		expect(url.hash.split(".")[2]).toBe(String(expires));
	});

	it("emails the link to the vendor", async () => {
		const s = store();

		const res = await s.admin("admin/vendors/settings-link", { vendorId: "v1" }, ADMIN_USER);

		expect(res.body.emailed).toBe(true);
		expect(s.mail).toHaveLength(1);
		expect(s.mail[0]?.to).toBe("v1@example.com");
		expect(s.mail[0]?.text).toContain(res.body.url);
		expect(s.mail[0]?.html).toContain(`href="${res.body.url}"`);
	});

	it("escapes the vendor's name in the email", async () => {
		const s = store(MOCK, {
			vendors: [vendor("v1", 300, { name: "<img src=x onerror=alert(1)>" })],
		});

		await s.admin("admin/vendors/settings-link", { vendorId: "v1" }, ADMIN_USER);

		expect(s.mail[0]?.html).not.toContain("<img");
		expect(s.mail[0]?.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
	});

	it("still returns the link when there is no mail transport, or it fails", async () => {
		const s = store();
		Object.assign(s.ctx, { email: undefined });
		const none = await s.admin("admin/vendors/settings-link", { vendorId: "v1" }, ADMIN_USER);
		Object.assign(s.ctx, {
			email: {
				async send() {
					throw new Error("smtp down");
				},
			},
		});
		const failed = await s.admin("admin/vendors/settings-link", { vendorId: "v1" }, ADMIN_USER);

		for (const res of [none, failed]) {
			expect(res.status).toBe(200);
			expect(res.body.emailed).toBe(false);
			expect(res.body.url).toContain("#token=");
		}
	});

	it("makes every earlier link for that vendor stop working, and no other vendor's", async () => {
		const s = store();
		const first = await s.link("v1");
		const other = await s.link("v2");
		expect((await s.as(first, "vendor/settings", {}, "GET")).status).toBe(200);

		const second = await s.link("v1");

		expect(second).not.toBe(first);
		expect((await s.as(first, "vendor/settings", {}, "GET")).status).toBe(401);
		expect((await s.as(second, "vendor/settings", {}, "GET")).status).toBe(200);
		expect((await s.as(other, "vendor/settings", {}, "GET")).body.name).toBe("Vendor v2");
	});

	it("answers 404 for a vendor that does not exist and 400 without an id", async () => {
		const s = store();

		const unknown = await s.admin("admin/vendors/settings-link", { vendorId: "v9" }, ADMIN_USER);
		const missing = await s.admin("admin/vendors/settings-link", {}, ADMIN_USER);

		expect(unknown.status).toBe(404);
		expect(missing.status).toBe(400);
		expect(s.mail).toEqual([]);
	});
});

describe("GET admin/vendors", () => {
	it("says whether each vendor has a shipping rule, beside sellBlock", async () => {
		const s = store(MOCK, {
			vendors: [vendor("v1", 300), vendor("v2", 400, { shippingRules: [] })],
		});

		const res = await s.admin("admin/vendors", {}, EDITOR_USER, "GET");

		const byId = Object.fromEntries(
			(res.body.items as Array<Vendor & { shipsPhysical: boolean; sellBlock: unknown }>).map(
				(item) => [item.id, { shipsPhysical: item.shipsPhysical, sellBlock: item.sellBlock }],
			),
		);
		expect(byId).toEqual({
			v1: { shipsPhysical: true, sellBlock: null },
			v2: { shipsPhysical: false, sellBlock: null },
		});
	});
});
