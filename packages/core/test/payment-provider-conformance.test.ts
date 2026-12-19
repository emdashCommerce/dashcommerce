/**
 * Runs the experimental PaymentProvider conformance kit against the in-memory
 * mock. Real adapters (Paystack, Flutterwave) live in their own packages.
 */

import { describe, expect, it } from "bun:test";
import {
	CheckoutRefusedError,
	type PaymentProvider,
	createMockPaymentProvider,
	getPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import {
	type PaymentProviderConformanceOptions,
	paymentProviderConformanceChecks,
} from "../src/payment-provider/testing";
import { describePaymentProviderConformance } from "./helpers/payment-provider-conformance";

const WEBHOOK_SECRET = "test-secret";
const WEBHOOK_BODY = JSON.stringify({
	id: "evt_conformance_1",
	type: "charge.succeeded",
	orderDraftId: "0123456789abcdef0123456789abcdef",
	paymentReference: "mock_pay_conformance",
	checkoutReference: "mock_ref_conformance",
	amount: 2500,
	currency: "KES",
	email: "conformance@example.com",
});

describePaymentProviderConformance("PaymentProvider conformance (mock)", () => ({
	createProvider: () => createMockPaymentProvider({ id: "conformance-mock" }),
	createProviderForHttpError: () =>
		createMockPaymentProvider({
			id: "conformance-mock",
			failRefund: true,
			getPaymentStatusResult: { status: "failed", reason: "conformance: provider error" },
		}),
	credentials: { secretKey: "test", webhookSecret: WEBHOOK_SECRET },
	paymentReference: "mock_pay_conformance",
	webhook: {
		rawBody: WEBHOOK_BODY,
		secret: WEBHOOK_SECRET,
		sign: (_rawBody, secret) => (secret === WEBHOOK_SECRET ? "signed" : "invalid"),
	},
	registry: {
		register: (provider) => {
			registerPaymentProvider(provider, { override: true });
		},
		get: getPaymentProvider,
	},
	resetRegistry: resetPaymentProviders,
}));

describe("conformance kit: subscription check", () => {
	const subscriptionsCheck = (provider: PaymentProvider, subscriptions?: object) => {
		const check = paymentProviderConformanceChecks({
			createProvider: () => provider,
			credentials: { secretKey: "test", webhookSecret: WEBHOOK_SECRET },
			paymentReference: "mock_pay_conformance",
			webhook: { rawBody: WEBHOOK_BODY, secret: WEBHOOK_SECRET, sign: () => "signed" },
			respond: () => new Response("{}", { status: 200 }),
			registry: { register: () => {}, get: () => undefined },
			subscriptions: subscriptions as PaymentProviderConformanceOptions["subscriptions"],
		}).find((c) => c.id === "subscriptions");
		if (!check) throw new Error("subscription check missing");
		return check.run();
	};

	const fixtures = { action: { providerSubscriptionId: "plan_1" } };

	/** A provider with subscriptions whose cancel ends the subscription now. */
	function withSubscriptions(overrides: Partial<PaymentProvider> = {}): PaymentProvider {
		const base = createMockPaymentProvider({ id: "conformance-subs" });
		return {
			...base,
			capabilities: { ...base.capabilities, subscriptions: true },
			async cancelSubscription(ctx, input) {
				const res = await ctx.http.fetch("https://provider.example/cancel", { method: "POST" });
				if (!res.ok) throw new Error(`provider answered ${res.status}`);
				return { providerSubscriptionId: input.providerSubscriptionId, status: "canceled" };
			},
			...overrides,
		};
	}

	it("passes a provider that follows the contract", async () => {
		await subscriptionsCheck(withSubscriptions(), fixtures);
	});

	it("skips a provider without subscriptions", async () => {
		await subscriptionsCheck(createMockPaymentProvider({ id: "conformance-plain" }));
	});

	it("asks for fixtures when the provider has subscriptions", async () => {
		await expect(subscriptionsCheck(withSubscriptions())).rejects.toThrow(/needs `subscriptions`/);
	});

	it("fails a period-end provider whose cancel ends the subscription now", async () => {
		const provider = withSubscriptions({
			capabilities: { subscriptions: true, subscriptionCancel: "period_end" },
		});
		await expect(subscriptionsCheck(provider, fixtures)).rejects.toThrow(/period_end/);
	});

	it("fails a subscription event with a token but no ref", async () => {
		const provider = withSubscriptions({
			parseWebhookEvent: () => ({
				type: "subscription.updated",
				providerId: "conformance-subs",
				providerEventId: "evt_1",
				providerSubscriptionId: "plan_1",
				providerSubscriptionToken: "tok_1",
				status: "active",
				raw: {},
			}),
		});
		await expect(
			subscriptionsCheck(provider, { ...fixtures, webhookBodies: ["{}"] }),
		).rejects.toThrow(/token only with a ref/);
	});

	it("fails a refused checkout that calls the provider first", async () => {
		const provider = withSubscriptions({
			async initCheckout(ctx) {
				await ctx.http.fetch("https://provider.example/plan", { method: "POST" }).catch(() => {});
				throw new CheckoutRefusedError("One subscription per order.");
			},
		});
		await expect(
			subscriptionsCheck(provider, { ...fixtures, refusedCheckoutInput: { mode: "subscription" } }),
		).rejects.toThrow(/called the provider 1 time/);
	});
});
