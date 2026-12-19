/**
 * Runs the experimental PaymentProvider conformance kit against the in-memory
 * mock. Real adapters (Paystack, Flutterwave) live in their own packages.
 */

import { describe, expect, it } from "bun:test";
import {
	CheckoutRefusedError,
	type PaymentProvider,
	RefundRefusedError,
	TrialNotPossibleError,
	createMockPaymentProvider,
	getPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
	stripePaymentProvider,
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

describe("conformance kit: free-trial check", () => {
	const trialsCheck = (provider: PaymentProvider, subscriptionTrials?: object) => {
		const check = paymentProviderConformanceChecks({
			createProvider: () => provider,
			credentials: { secretKey: "test", webhookSecret: WEBHOOK_SECRET },
			paymentReference: "mock_pay_conformance",
			webhook: { rawBody: WEBHOOK_BODY, secret: WEBHOOK_SECRET, sign: () => "signed" },
			respond: () => new Response("{}", { status: 200 }),
			registry: { register: () => {}, get: () => undefined },
			subscriptionTrials:
				subscriptionTrials as PaymentProviderConformanceOptions["subscriptionTrials"],
		}).find((c) => c.id === "subscriptionTrials");
		if (!check) throw new Error("free-trial check missing");
		return check.run();
	};

	const trialEndsAt = "2027-01-01T00:00:00.000Z";
	const fixtures = {
		start: {
			paymentReference: "ref_ok",
			trialEndsAt,
			customerEmail: "a@example.com",
			currency: "KES",
		},
		notPossible: {
			paymentReference: "ref_no_reuse",
			trialEndsAt,
			customerEmail: "a@example.com",
			currency: "KES",
		},
	};

	/** A card-check trial provider that follows the contract. */
	function withTrials(overrides: Partial<PaymentProvider> = {}): PaymentProvider {
		const base = createMockPaymentProvider({ id: "conformance-trials" });
		const started = new Map<string, string>();
		return {
			...base,
			capabilities: { ...base.capabilities, subscriptions: true, subscriptionTrials: "card_check" },
			cardCheckAmounts: { KES: 1000 },
			async initCheckout(ctx, input, creds) {
				return { ...(await base.initCheckout(ctx, input, creds)), cardCheck: { amount: 1000 } };
			},
			async startTrialSubscription(_ctx, input) {
				if (input.paymentReference === "ref_no_reuse") {
					throw new TrialNotPossibleError("card can't be charged again");
				}
				const ref = started.get(input.paymentReference) ?? `SUB_${started.size + 1}`;
				started.set(input.paymentReference, ref);
				return {
					providerSubscriptionId: "plan_1",
					providerSubscriptionRef: ref,
					status: "trialing",
					trialEndsAt: input.trialEndsAt,
				};
			},
			...overrides,
		};
	}

	it("passes a provider that follows the contract", async () => {
		await trialsCheck(withTrials(), fixtures);
	});

	it("skips a provider without card-check trials", async () => {
		await trialsCheck(createMockPaymentProvider({ id: "conformance-plain" }));
	});

	it("asks for fixtures when the provider has card-check trials", async () => {
		await expect(trialsCheck(withTrials())).rejects.toThrow(/needs `subscriptionTrials`/);
	});

	it("fails a provider that declares trials without startTrialSubscription", async () => {
		await expect(
			trialsCheck(withTrials({ startTrialSubscription: undefined }), fixtures),
		).rejects.toThrow(/must implement startTrialSubscription/);
	});

	it("fails a trial checkout with no card check, or a fractional one", async () => {
		const base = createMockPaymentProvider({ id: "conformance-trials" });
		await expect(
			trialsCheck(withTrials({ initCheckout: base.initCheckout }), fixtures),
		).rejects.toThrow(/positive integer amount/);
		await expect(
			trialsCheck(
				withTrials({
					async initCheckout(ctx, input, creds) {
						return { ...(await base.initCheckout(ctx, input, creds)), cardCheck: { amount: 10.5 } };
					},
				}),
				fixtures,
			),
		).rejects.toThrow(/positive integer amount/);
	});

	it("fails cardCheckAmounts that disagree with the checkout", async () => {
		await expect(
			trialsCheck(withTrials({ cardCheckAmounts: { KES: 500 } }), fixtures),
		).rejects.toThrow(/must match the card check/);
	});

	it("fails a start that makes a new subscription on each retry", async () => {
		let n = 0;
		const provider = withTrials({
			async startTrialSubscription() {
				n += 1;
				return {
					providerSubscriptionId: "plan_1",
					providerSubscriptionRef: `SUB_${n}`,
					status: "trialing",
				};
			},
		});
		await expect(trialsCheck(provider, fixtures)).rejects.toThrow(/must be idempotent/);
	});

	it("fails a card that can't be billed reported as a plain error", async () => {
		const ok = withTrials();
		const provider = withTrials({
			async startTrialSubscription(ctx, input, creds) {
				if (input.paymentReference === "ref_no_reuse") throw new Error("not reusable");
				return ok.startTrialSubscription?.(ctx, input, creds) as ReturnType<
					NonNullable<PaymentProvider["startTrialSubscription"]>
				>;
			},
		});
		await expect(trialsCheck(provider, fixtures)).rejects.toThrow(/TrialNotPossibleError/);
	});
});

describe("conformance kit: refund refusals", () => {
	const base = (): PaymentProviderConformanceOptions => ({
		createProvider: () => createMockPaymentProvider({ id: "conformance-mock" }),
		credentials: { secretKey: "test", webhookSecret: WEBHOOK_SECRET },
		paymentReference: "mock_pay_conformance",
		webhook: { rawBody: WEBHOOK_BODY, secret: WEBHOOK_SECRET, sign: () => "signed" },
		registry: { register: () => {}, get: () => undefined },
	});
	/** A mock whose refund throws what `fail` returns. */
	const failing = (fail: () => Error): PaymentProvider => ({
		...createMockPaymentProvider({ id: "conformance-mock" }),
		async refund() {
			throw fail();
		},
	});
	const refuse = () => new Response("{}", { status: 400 });
	const run = (options: PaymentProviderConformanceOptions, id: string) => {
		const check = paymentProviderConformanceChecks(options).find((c) => c.id === id);
		if (!check) throw new Error(`no ${id} check`);
		return check.run();
	};

	it("adds the refusal check only when a refusal fixture is given", () => {
		expect(paymentProviderConformanceChecks(base()).some((c) => c.id === "refundRefusal")).toBe(
			false,
		);
	});

	it("passes a provider that throws RefundRefusedError on a refusal", async () => {
		const options = {
			...base(),
			createProvider: () => failing(() => new RefundRefusedError("Below the minimum")),
			refundRefusal: refuse,
		};
		await run(options, "refundRefusal");
	});

	it("fails a provider that reports a refusal as a plain Error", async () => {
		const options = {
			...base(),
			createProvider: () => failing(() => new Error("Below the minimum")),
			refundRefusal: refuse,
		};
		await expect(run(options, "refundRefusal")).rejects.toThrow("RefundRefusedError");
	});

	it("fails a provider that reports a provider error as refused", async () => {
		const options = {
			...base(),
			createProviderForHttpError: () => failing(() => new RefundRefusedError("Bad gateway")),
		};
		await expect(run(options, "providerErrors")).rejects.toThrow("may hide a refund");
	});
});

describe("conformance kit: cancelCheckout check", () => {
	const input = {
		checkoutReference: "cs_test_earlier",
		checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_earlier",
		orderDraftId: "0123456789abcdef0123456789abcdef",
	};
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json" },
		});
	const cancelCheck = (
		provider: PaymentProvider,
		overrides: Partial<PaymentProviderConformanceOptions> = {},
	) => {
		const check = paymentProviderConformanceChecks({
			createProvider: () => provider,
			credentials: { secretKey: "test", webhookSecret: WEBHOOK_SECRET },
			paymentReference: "mock_pay_conformance",
			webhook: { rawBody: WEBHOOK_BODY, secret: WEBHOOK_SECRET, sign: () => "signed" },
			respond: () => json({ status: "cancelled" }),
			registry: { register: () => {}, get: () => undefined },
			cancelCheckout: input,
			...overrides,
		}).find((c) => c.id === "cancelCheckout");
		if (!check) throw new Error("cancelCheckout check missing");
		return check.run();
	};

	/** Stops a checkout through one provider call, as a real adapter would. */
	function withCancel(overrides: Partial<PaymentProvider> = {}): PaymentProvider {
		return {
			...createMockPaymentProvider({ id: "conformance-cancel" }),
			async cancelCheckout(ctx) {
				const res = await ctx.http?.fetch("https://provider.example/cancel", { method: "POST" });
				if (!res?.ok) throw new Error(`provider answered ${res?.status}`);
				return { status: "cancelled" };
			},
			...overrides,
		};
	}

	it("passes Stripe, which expires the Checkout Session", async () => {
		const calls: string[] = [];
		await cancelCheck(stripePaymentProvider, {
			respond: ({ url, method }) => {
				calls.push(`${method} ${new URL(url).pathname}`);
				return json({ id: input.checkoutReference, object: "checkout.session", status: "expired" });
			},
		});
		expect(calls).toEqual(["POST /v1/checkout/sessions/cs_test_earlier/expire"]);
	});

	it("passes a provider that follows the contract", async () => {
		await cancelCheck(withCancel());
	});

	it("skips a provider without cancelCheckout", async () => {
		await cancelCheck(createMockPaymentProvider({ id: "conformance-plain" }), {
			cancelCheckout: undefined,
		});
	});

	it("asks for fixtures when the provider has cancelCheckout", async () => {
		await expect(cancelCheck(withCancel(), { cancelCheckout: undefined })).rejects.toThrow(
			/needs `cancelCheckout` fixtures/,
		);
	});

	it("fails an unknown status", async () => {
		const provider = withCancel({
			async cancelCheckout() {
				return { status: "gone" } as unknown as { status: "cancelled" };
			},
		});
		await expect(cancelCheck(provider)).rejects.toThrow(/must return \{ status/);
	});

	it("fails a provider that reports cancelled despite a provider error", async () => {
		const provider = withCancel({
			async cancelCheckout(ctx) {
				await ctx.http?.fetch("https://provider.example/cancel", { method: "POST" });
				return { status: "cancelled" };
			},
		});
		await expect(cancelCheck(provider)).rejects.toThrow(/despite a provider HTTP error/);
	});
});
