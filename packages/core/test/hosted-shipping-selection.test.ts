import { afterEach, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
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
