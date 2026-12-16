import { expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { checkoutRoutes } from "../src/routes/checkout";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

const EMBEDDED = {
	"settings:stripeSecretKey": "sk_test_embedded",
	"settings:checkoutMode": "embedded",
};

function createIntent(ctx: ReturnType<typeof makeRouteContext>["ctx"], sessionId: string) {
	return checkoutRoutes["checkout/create-intent"].handler(
		{
			...ctx,
			request: new Request("https://shop.example/checkout/create-intent", {
				method: "POST",
				headers: { Cookie: `dashcommerce_sid=${sessionId}` },
			}),
			input: {},
		} as RouteContext,
		ctx,
	);
}

it("refuses a PaymentIntent for physical goods with no delivery option chosen", async () => {
	const { ctx, kvStore } = makeRouteContext(EMBEDDED);
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return product && { ...product, data: { ...product.data, is_virtual: false } };
	};
	const cart = ticketCart("embedded-no-delivery");
	await ctx.kv.set(`cart:${cart.sessionId}`, cart);

	// The harness throws on any outbound HTTP, so reaching Stripe fails the test.
	const response = await createIntent(ctx, cart.sessionId);

	expect(response.status).toBe(409);
	expect((await response.json()).code).toBe("shipping_selection_required");
	expect([...kvStore.keys()].some((key) => key.startsWith("draft:"))).toBe(false);
});

it("refuses a PaymentIntent when tax is left to Stripe Tax", async () => {
	const { ctx, kvStore } = makeRouteContext({ ...EMBEDDED, "settings:taxMode": "stripe_tax" });
	const cart = ticketCart("embedded-stripe-tax");
	await ctx.kv.set(`cart:${cart.sessionId}`, cart);

	const response = await createIntent(ctx, cart.sessionId);

	expect(response.status).toBe(409);
	expect((await response.json()).code).toBe("stripe_tax_requires_hosted_checkout");
	expect([...kvStore.keys()].some((key) => key.startsWith("draft:"))).toBe(false);
});

it("still creates a PaymentIntent for a digital cart with core-calculated tax", async () => {
	const calls: string[] = [];
	const { ctx } = makeRouteContext(EMBEDDED, async (url) => {
		calls.push(url);
		return Response.json({ id: "pi_1", client_secret: "pi_1_secret" });
	});
	const cart = ticketCart("embedded-digital");
	await ctx.kv.set(`cart:${cart.sessionId}`, cart);

	const response = await createIntent(ctx, cart.sessionId);

	expect(response.status).toBe(200);
	expect((await response.json()).clientSecret).toBe("pi_1_secret");
	expect(calls.some((url) => url.includes("/payment_intents"))).toBe(true);
});
