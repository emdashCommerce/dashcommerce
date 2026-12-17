import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes } from "../src/routes/checkout";
import type { CartState, Vendor } from "../src/types";
import { ADMIN_USER, makeRouteContext, ticketCart } from "./helpers/route-harness";

beforeEach(() => resetPaymentProviders());
afterEach(() => resetPaymentProviders());

function vendor(overrides: Partial<Vendor> = {}): Vendor {
	return {
		id: "v1",
		name: "Secret Vendor Ltd",
		email: "v1@example.com",
		onboardingStatus: "pending",
		platformFeePercent: 0,
		detailsSubmitted: false,
		chargesEnabled: false,
		payoutsEnabled: false,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

const stripeReady = { stripeAccountId: "acct_secret", chargesEnabled: true };
const flwReady = {
	paymentAccounts: {
		flw: { accountReference: "RS_V1", status: "active" as const, updatedAt: "2026-01-01T00:00:00Z" },
	},
};

/** A store whose one product belongs to vendor `v1`. */
function store(kv: Record<string, unknown>, seller: Vendor | null) {
	const harness = makeRouteContext({ "settings:defaultCurrency": "KES", ...kv });
	const { ctx, getCol } = harness;
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return product && { ...product, data: { ...product.data, vendor_id: "v1" } };
	};
	if (seller) getCol("vendors").set("v1", seller);
	const request = (path: string, sessionId: string, input: Record<string, unknown> = {}) =>
		({
			...ctx,
			input,
			request: new Request(`https://shop.example/${path}`, {
				method: "POST",
				headers: { Cookie: `dashcommerce_sid=${sessionId}` },
			}),
		}) as RouteContext;
	const addToCart = (sessionId: string) =>
		cartRoutes["cart/items"].handler(
			request("cart/items", sessionId, { productId: "prod_ticket" }),
			ctx,
		) as Promise<Response>;
	return { ...harness, request, addToCart };
}

const CONNECT = { "settings:stripeSecretKey": "sk_test_x", "settings:connectEnabled": true };

describe("adding a vendor's product to the cart", () => {
	it("is refused on Stripe Connect until the vendor can take charges", async () => {
		const { addToCart, getCol } = store(CONNECT, vendor({ stripeAccountId: "acct_secret" }));

		const refused = await addToCart("s1");
		expect(refused.status).toBe(409);
		const body = await refused.text();
		expect(JSON.parse(body).code).toBe("seller_unavailable");
		// Shoppers are not told who the vendor is or what is wrong with their account.
		expect(body).not.toContain("Secret Vendor");
		expect(body).not.toContain("acct_secret");

		getCol("vendors").set("v1", vendor(stripeReady));
		expect((await addToCart("s1")).status).toBe(200);
	});

	it("is allowed when the store has no marketplace, since the platform is the seller", async () => {
		const { addToCart } = store({ "settings:stripeSecretKey": "sk_test_x" }, vendor());

		expect((await addToCart("s2")).status).toBe(200);
	});

	it("is refused on a split provider until the vendor has an active account with it", async () => {
		registerPaymentProvider({
			...createMockPaymentProvider({ id: "flw" }),
			capabilities: { splits: true },
		});
		const kv = { "settings:paymentProvider": "flw", "settings:flwSecretKey": "test-key" };
		const { addToCart, getCol } = store(kv, vendor(stripeReady));

		expect((await addToCart("s3")).status).toBe(409);
		getCol("vendors").set("v1", vendor(flwReady));
		expect((await addToCart("s3")).status).toBe(200);
	});

	it("is refused for a suspended vendor, whatever their payout account says", async () => {
		const { addToCart } = store(CONNECT, vendor({ ...stripeReady, suspended: true }));

		expect((await addToCart("s4")).status).toBe(409);
	});
});

describe("checking out", () => {
	it("refuses a cart holding a vendor who was suspended after the item went in", async () => {
		const provider = createMockPaymentProvider();
		let providerCalls = 0;
		registerPaymentProvider({
			...provider,
			capabilities: { splits: true },
			async initCheckout(...args) {
				providerCalls++;
				return provider.initCheckout(...args);
			},
		});
		const { ctx, request, kvStore } = store(
			{
				"settings:paymentProvider": "mock",
				"settings:checkoutMode": "hosted",
				"settings:mockSecretKey": "mock-secret-key",
			},
			vendor({
				suspended: true,
				paymentAccounts: {
					mock: { accountReference: "RS_V1", status: "active", updatedAt: "2026-01-01T00:00:00Z" },
				},
			}),
		);
		const cart = ticketCart("s5") as CartState;
		cart.items[0]!.vendorId = "v1";
		await ctx.kv.set(`cart:${cart.sessionId}`, cart);

		const res = (await checkoutRoutes["checkout/create-session"].handler(
			request("checkout/create-session", "s5"),
			ctx,
		)) as Response;

		expect(res.status).toBe(409);
		expect(await res.text()).toContain("seller unavailable");
		expect(providerCalls).toBe(0);
		expect([...kvStore.keys()].some((key) => key.startsWith("draft:"))).toBe(false);
	});
});

describe("a product that changed vendor while it sat in a cart", () => {
	const account = (reference: string) => ({
		paymentAccounts: {
			mock: { accountReference: reference, status: "active" as const, updatedAt: "2026-01-01T00:00:00Z" },
		},
	});
	const MOCK = {
		"settings:paymentProvider": "mock",
		"settings:checkoutMode": "hosted",
		"settings:mockSecretKey": "mock-secret-key",
	};
	/** Check out a cart whose line still names `v_old`; the product now belongs to `v1`. */
	async function checkout(current: Vendor) {
		registerPaymentProvider({ ...createMockPaymentProvider(), capabilities: { splits: true } });
		const { ctx, request, getCol } = store(MOCK, current);
		getCol("vendors").set("v_old", vendor({ id: "v_old", ...account("RS_OLD") }));
		const cart = ticketCart("s7") as CartState;
		cart.items[0]!.vendorId = "v_old";
		await ctx.kv.set(`cart:${cart.sessionId}`, cart);
		const res = (await checkoutRoutes["checkout/create-session"].handler(
			request("checkout/create-session", "s7"),
			ctx,
		)) as Response;
		const saved = await ctx.kv.get<CartState>(`cart:${cart.sessionId}`);
		return { status: res.status, paidVendor: saved?.items[0]?.vendorId };
	}

	it("is refused when its current vendor is suspended, though the old one is fine", async () => {
		expect((await checkout(vendor({ suspended: true, ...account("RS_V1") }))).status).toBe(409);
	});

	it("pays its current vendor, not the one named in the cart", async () => {
		const result = await checkout(vendor(account("RS_V1")));
		expect(result.status).toBe(200);
		expect(result.paidVendor).toBe("v1");
	});
});

describe("the operator", () => {
	async function admin(
		ctx: Parameters<(typeof adminApiRoutes)[string]["handler"]>[1],
		method: "GET" | "PATCH",
		input?: Record<string, unknown>,
	) {
		const route = method === "GET" ? "admin/vendors" : "admin/vendors/item";
		const routeCtx = {
			request: new Request(`http://test/${route}?id=v1`, { method }),
			input,
			user: ADMIN_USER,
		} as unknown as RouteContext;
		const res = (await adminApiRoutes[route].handler(routeCtx, ctx)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	it("suspends and reinstates a vendor, and sees why a vendor is not selling", async () => {
		const { ctx, addToCart } = store(CONNECT, vendor(stripeReady));
		const sellBlock = async () =>
			((await admin(ctx, "GET")).body.items as Array<{ sellBlock: string | null }>)[0]?.sellBlock;

		expect(await sellBlock()).toBeNull();

		expect((await admin(ctx, "PATCH", { suspended: true })).status).toBe(200);
		expect(await sellBlock()).toBe("suspended");
		expect((await addToCart("s6")).status).toBe(409);

		expect((await admin(ctx, "PATCH", { suspended: false })).status).toBe(200);
		expect(await sellBlock()).toBeNull();
		expect((await addToCart("s6")).status).toBe(200);
	});

	it("cannot suspend with anything but true or false", async () => {
		const { ctx } = store(CONNECT, vendor(stripeReady));

		expect((await admin(ctx, "PATCH", { suspended: "yes" })).status).toBe(400);
	});
});
