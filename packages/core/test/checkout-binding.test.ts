import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { createLock, getLock, newLock } from "../src/cart/lock";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { type CheckoutDraftSnapshot, checkoutRoutes, draftKey } from "../src/routes/checkout";
import { ROUTES, toNativeRoutes, withPrecalculatedTax } from "../src/sandbox-entry";
import {
	deliverWebhook,
	makeRouteContext,
	startCheckout,
	ticketCart,
} from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const settings = {
	"settings:paymentProvider": "mock",
	"settings:checkoutMode": "hosted",
	"settings:mockSecretKey": "mock-secret-key",
	"settings:mockWebhookSecret": "test-secret",
	"settings:otherSecretKey": "other-secret-key",
	"settings:otherWebhookSecret": "test-secret",
};

const mockHeaders = { "x-mock-signature": "signed" };

function charge(draftId: string, checkoutReference = `mock_ref_${draftId}`) {
	return {
		id: "evt_checkout_binding",
		type: "charge.succeeded",
		orderDraftId: draftId,
		paymentReference: "pay_checkout_binding",
		checkoutReference,
		amount: 150000,
		currency: "KES",
	};
}

describe("checkout draft binding", () => {
	it("requires POST before contacting the payment provider", async () => {
		const { ctx, kvStore } = makeRouteContext(settings);
		const provider = createMockPaymentProvider();
		let calls = 0;
		registerPaymentProvider({
			...provider,
			async initCheckout(...args) {
				calls++;
				return provider.initCheckout(...args);
			},
		});
		const sessionId = "sess_get_checkout";
		await ctx.kv.set(`cart:${sessionId}`, ticketCart(sessionId));
		const request = new Request("https://shop.example/checkout/create-session", {
			headers: { Cookie: `dashcommerce_sid=${sessionId}` },
		});

		const response = await checkoutRoutes["checkout/create-session"].handler(
			{
				...ctx,
				request,
			} as RouteContext,
			ctx,
		);

		expect(response.status).toBe(405);
		expect(response.headers.get("Allow")).toBe("POST");
		expect(calls).toBe(0);
		expect(Array.from(kvStore.keys()).some((key) => key.startsWith("draft:"))).toBe(false);
	});

	it("waits for the provider's checkout reference before settling", async () => {
		const { ctx, getCol } = makeRouteContext(settings);
		const provider = createMockPaymentProvider();
		registerPaymentProvider({
			...provider,
			async initCheckout(...args) {
				const [, input] = args;
				const draft = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(input.orderDraftId));
				expect(draft?.providerId).toBe("mock");
				expect(draft?.checkoutReference).toBeUndefined();

				const earlyDelivery = await deliverWebhook(
					ctx,
					JSON.stringify(charge(input.orderDraftId)),
					mockHeaders,
				);
				expect(earlyDelivery.status).toBe(500);
				expect(getCol("orders").size).toBe(0);
				return provider.initCheckout(...args);
			},
		});

		const draftId = await startCheckout(ctx, "sess_early_webhook");
		const draft = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(draftId));
		expect(draft?.checkoutReference).toBe(`mock_ref_${draftId}`);
		const retry = await deliverWebhook(ctx, JSON.stringify(charge(draftId)), mockHeaders);
		expect(retry.status).toBe(200);
		expect(getCol("orders").size).toBe(1);
	});

	it("rejects a charge from another provider without settling the draft", async () => {
		registerPaymentProvider(createMockPaymentProvider());
		registerPaymentProvider(createMockPaymentProvider({ id: "other" }));
		const { ctx, getCol } = makeRouteContext(settings);
		const draftId = await startCheckout(ctx, "sess_wrong_provider");
		const body = JSON.stringify(charge(draftId));

		const mismatch = await deliverWebhook(ctx, body, { "x-other-signature": "signed" });
		expect(mismatch.status).toBe(500);
		expect(getCol("orders").size).toBe(0);
		expect(await ctx.kv.get(draftKey(draftId))).not.toBeNull();

		expect((await deliverWebhook(ctx, body, mockHeaders)).status).toBe(200);
		expect(getCol("orders").size).toBe(1);
	});

	it("rejects a webhook with a different checkout reference", async () => {
		registerPaymentProvider(createMockPaymentProvider());
		const { ctx, getCol } = makeRouteContext(settings);
		const draftId = await startCheckout(ctx, "sess_wrong_reference");

		const response = await deliverWebhook(
			ctx,
			JSON.stringify(charge(draftId, "another_checkout")),
			mockHeaders,
		);
		expect(response.status).toBe(500);
		expect(getCol("orders").size).toBe(0);
	});

	it("only releases a stock lock after a failure from the matching checkout", async () => {
		registerPaymentProvider(createMockPaymentProvider());
		const { ctx } = makeRouteContext(settings);
		const sessionId = "sess_failure_binding";
		const draftId = await startCheckout(ctx, sessionId);
		await createLock(ctx, newLock(draftId, sessionId, [{ productId: "prod_ticket", quantity: 1 }]));

		const badFailure = { ...charge(draftId, "another_checkout"), type: "charge.failed" };
		expect((await deliverWebhook(ctx, JSON.stringify(badFailure), mockHeaders)).status).toBe(500);
		expect(await getLock(ctx, draftId)).not.toBeNull();

		const validFailure = { ...charge(draftId), type: "charge.failed" };
		expect((await deliverWebhook(ctx, JSON.stringify(validFailure), mockHeaders)).status).toBe(200);
		expect(await getLock(ctx, draftId)).toBeNull();
	});

	it("requires the live verification reference to match and keeps retries idempotent", async () => {
		const { ctx, getCol } = makeRouteContext(settings);
		let reference = "another_checkout";
		registerPaymentProvider({
			...createMockPaymentProvider(),
			async getPaymentStatus() {
				return { status: "succeeded", checkoutReference: reference };
			},
		});
		const draftId = await startCheckout(ctx, "sess_live_reference");
		const body = JSON.stringify(charge(draftId));

		expect((await deliverWebhook(ctx, body, mockHeaders)).status).toBe(500);
		expect(getCol("orders").size).toBe(0);
		reference = `mock_ref_${draftId}`;
		expect((await deliverWebhook(ctx, body, mockHeaders)).status).toBe(200);
		const repeat = await deliverWebhook(ctx, body, mockHeaders);
		expect(await repeat.json()).toEqual({ received: true, duplicate: true });
		expect(getCol("orders").size).toBe(1);
	});

	it("still settles a legacy draft that has no provider or checkout reference", async () => {
		registerPaymentProvider(createMockPaymentProvider());
		const draftId = "0123456789abcdef0123456789abcdef";
		const { ctx, getCol } = makeRouteContext({
			...settings,
			[draftKey(draftId)]: {
				cart: ticketCart("sess_legacy_draft"),
				ttlMs: 900000,
				createdAt: new Date().toISOString(),
			} satisfies CheckoutDraftSnapshot,
		});

		const delivery = await deliverWebhook(ctx, JSON.stringify(charge(draftId)), mockHeaders);
		expect(delivery.status).toBe(200);
		expect(getCol("orders").size).toBe(1);
	});
});

describe("precalculated tax for native checkout integrations", () => {
	it("keeps the server-priced total through cart and hosted checkout while ordinary carts collect store tax", async () => {
		const { ctx, kvStore } = makeRouteContext({
			...settings,
			"settings:defaultCurrency": "KES",
			"settings:enabledCurrencies": ["KES"],
			"settings:taxMode": "flat",
			"settings:flatTaxRatePercent": 10,
		});
		const provider = createMockPaymentProvider();
		const amounts: number[] = [];
		registerPaymentProvider({
			...provider,
			async initCheckout(credentials, checkout) {
				amounts.push(checkout.amount);
				return provider.initCheckout(credentials, checkout);
			},
		});

		const routes = toNativeRoutes(ROUTES);
		const post = async (
			path: string,
			session: string,
			input: Record<string, unknown>,
			prepriced = false,
		) => {
			const context = {
				...ctx,
				input,
				request: new Request(`https://shop.example/${path}`, {
					method: "POST",
					headers: { Cookie: `dashcommerce_sid=${session}` },
				}),
			} as RouteContext;
			const response = (await routes[path]!.handler(
				prepriced ? withPrecalculatedTax(context) : context,
			)) as Response;
			if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
			return response.json();
		};

		const ticket = ticketCart("fixture");
		for (const [session, prepriced, amount, tax] of [
			["quoted", true, 150000, 0],
			["ordinary", false, 165000, 15000],
		] as const) {
			const line = await post(
				"cart/items",
				session,
				{ productId: "prod_ticket", quantity: 1, precalculatedTax: true },
				prepriced,
			);
			expect(line.cart.taxTotal.amount).toBe(tax);
			const contact = await post(
				"cart/contact",
				session,
				{
					email: ticket.customerEmail,
					billingAddress: ticket.billingAddress,
					shippingAddress: ticket.shippingAddress,
				},
				prepriced,
			);
			expect(contact.cart.total.amount).toBe(amount);
			const checkout = await post(
				"checkout/create-session",
				session,
				{ precalculatedTax: true },
				prepriced,
			);
			const draft = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(checkout.orderDraftId));
			expect(draft?.cart.taxTotal.amount).toBe(tax);
			expect(draft?.cart.total.amount).toBe(amount);
		}
		expect(amounts).toEqual([150000, 165000]);
		expect(kvStore.get("settings:flatTaxRatePercent")).toBe(10);
	});
});
