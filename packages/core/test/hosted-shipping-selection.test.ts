import { afterEach, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes } from "../src/routes/checkout";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

it("requires a fresh shipping selection for a physical download bundle with a withdrawn free rate", async () => {
	const { ctx, kvStore } = makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:checkoutMode": "hosted",
		"settings:mockSecretKey": "mock-secret-key",
	});
	const provider = createMockPaymentProvider();
	let providerCalls = 0;
	registerPaymentProvider({
		...provider,
		async initCheckout(...args) {
			providerCalls++;
			return provider.initCheckout(...args);
		},
	});
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return (
			product && { ...product, data: { ...product.data, is_virtual: false, is_downloadable: true } }
		);
	};

	const cart = ticketCart("delivery-required");
	cart.shippingAddress = { ...cart.shippingAddress!, postalCode: "00100" };
	cart.shippingMethod = {
		id: "withdrawn",
		label: "Free delivery",
		amount: { amount: 0, currency: "KES" },
	};
	await ctx.kv.set(`cart:${cart.sessionId}`, cart);
	const response = await checkoutRoutes["checkout/create-session"].handler(
		{
			...ctx,
			request: new Request("https://shop.example/checkout/create-session", {
				method: "POST",
				headers: { Cookie: `dashcommerce_sid=${cart.sessionId}` },
			}),
			input: {},
		} as RouteContext,
		ctx,
	);
	expect(response.status).toBe(409);
	const result = await response.json();
	expect(result.code).toBe("shipping_selection_required");
	expect(result.cart.items[0].isDigital).toBe(false);
	expect(result.cart.shippingMethod).toBeUndefined();
	expect(providerCalls).toBe(0);
	expect([...kvStore.keys()].some((key) => key.startsWith("draft:"))).toBe(false);
});

it("lists only delivery destinations viable for the cart's currency and zone precedence", async () => {
	const { ctx, getCol } = makeRouteContext({});
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return product && { ...product, data: { ...product.data, is_virtual: false } };
	};
	const cart = ticketCart("delivery-destinations");
	await ctx.kv.set(`cart:${cart.sessionId}`, cart);
	const zones = getCol("shipping_zones");
	zones.set("exclude-region", { order: 0, locations: [{ country: "KE", regions: ["Coast"] }] });
	zones.set("country", { order: 1, locations: [{ country: "KE" }] });
	zones.set("foreign", { order: 2, locations: [{ country: "US" }] });
	const methods = getCol("shipping_methods");
	methods.set("kes", {
		enabled: true,
		zoneId: "country",
		config: { type: "flat_rate", amount: { amount: 500, currency: "KES" } },
	});
	methods.set("usd", {
		enabled: true,
		zoneId: "foreign",
		config: { type: "flat_rate", amount: { amount: 500, currency: "USD" } },
	});

	const response = await cartRoutes["cart/delivery"].handler(
		{
			request: new Request("https://shop.example/cart/delivery", {
				headers: { Cookie: `dashcommerce_sid=${cart.sessionId}` },
			}),
		} as RouteContext,
		ctx,
	);
	expect(response.headers.get("cache-control")).toBe("private, no-store");
	expect(await response.json()).toEqual({
		digitalOnly: false,
		destinations: [{ country: "KE", anyRegion: true, regions: [], excludedRegions: ["Coast"] }],
	});
});

it("releases the new stock lock when the checkout draft write fails", async () => {
	const { ctx, kvStore } = makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:mockSecretKey": "mock-secret-key",
	});
	registerPaymentProvider(createMockPaymentProvider());
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return (
			product && { ...product, data: { ...product.data, manage_stock: true, stock_quantity: 2 } }
		);
	};
	ctx.kv.list = async () => [];
	const cart = ticketCart("lost-draft");
	await ctx.kv.set(`cart:${cart.sessionId}`, cart);
	const set = ctx.kv.set.bind(ctx.kv);
	let lockedBeforeFailure = false;
	ctx.kv.set = async (key, value) => {
		if (key.startsWith("draft:")) {
			lockedBeforeFailure = [...kvStore.keys()].some((entry) => entry.startsWith("lock:"));
			throw new Error("Draft write failed");
		}
		await set(key, value);
	};
	await expect(
		checkoutRoutes["checkout/create-session"].handler(
			{
				...ctx,
				request: new Request("https://shop.example/checkout/create-session", {
					method: "POST",
					headers: { Cookie: `dashcommerce_sid=${cart.sessionId}` },
				}),
			} as RouteContext,
			ctx,
		),
	).rejects.toThrow("Draft write failed");
	expect(lockedBeforeFailure).toBe(true);
	expect([...kvStore.keys()].some((key) => key.startsWith("lock:"))).toBe(false);
});
