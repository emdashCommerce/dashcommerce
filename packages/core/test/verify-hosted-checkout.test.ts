import { afterEach, expect, test } from "bun:test";
import {
	type PaymentStatusResult,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
	verifyHostedCheckoutPayment,
} from "../src/payment-provider";

const expectation = {
	providerId: "test-gateway",
	draftId: "a".repeat(32),
	checkoutReference: "checkout-123",
	amountMinor: 6_700_000,
	currency: "NGN",
};
const ctx = {
	kv: {
		async get<T>(key: string): Promise<T | null> {
			return key === "settings:test-gatewaySecretKey" ? ("test_secret" as T) : null;
		},
	},
	log: { info() {}, warn() {}, error() {} },
};

afterEach(resetPaymentProviders);

test.each(["charge-456", expectation.checkoutReference])(
	"verifies payment %s against the saved checkout reference",
	async (paymentReference) => {
		const calls: string[] = [];
		registerPaymentProvider({
			...createMockPaymentProvider({ id: expectation.providerId }),
			async getPaymentStatus(_runtime, reference, credentials) {
				calls.push(reference);
				expect(credentials.secretKey).toBe("test_secret");
				return {
					status: "succeeded",
					paymentReference,
					...(paymentReference === expectation.checkoutReference
						? {}
						: { checkoutReference: expectation.checkoutReference }),
					amount: expectation.amountMinor,
					currency: "ngn",
				};
			},
		});
		expect(await verifyHostedCheckoutPayment(ctx, expectation)).toEqual({
			status: "verified",
			payment: { ...expectation, paymentReference },
		});
		expect(calls).toEqual([expectation.checkoutReference]);
	},
);

test.each([
	[{ checkoutReference: "another-checkout", paymentReference: "charge-456" }, "reference"],
	[{ checkoutReference: undefined, paymentReference: "charge-456" }, "reference"],
	[{ paymentReference: "" }, "reference"],
	[{ amount: 6_699_999 }, "amount"],
	[{ amount: undefined }, "amount"],
	[{ currency: "USD" }, "currency"],
	[{ currency: undefined }, "currency"],
] as const)("rejects successful lookups with invalid evidence %j", async (override, reason) => {
	registerPaymentProvider(
		createMockPaymentProvider({
			id: expectation.providerId,
			getPaymentStatusResult: {
				status: "succeeded",
				checkoutReference: expectation.checkoutReference,
				amount: expectation.amountMinor,
				currency: "NGN",
				...override,
			},
		}),
	);
	expect(await verifyHostedCheckoutPayment(ctx, expectation)).toEqual({ status: "review", reason });
});

test.each(["pending", "failed"] satisfies PaymentStatusResult["status"][])(
	"keeps %s payments unverified",
	async (status) => {
		registerPaymentProvider(
			createMockPaymentProvider({
				id: expectation.providerId,
				getPaymentStatusResult: { status },
			}),
		);
		expect(await verifyHostedCheckoutPayment(ctx, expectation)).toEqual({ status });
	},
);

test("requires a registered adapter with credentials and a status lookup", async () => {
	expect(await verifyHostedCheckoutPayment(ctx, expectation)).toEqual({
		status: "review",
		reason: "provider_unavailable",
	});
	registerPaymentProvider(
		createMockPaymentProvider({ id: expectation.providerId, omitGetPaymentStatus: true }),
	);
	expect(await verifyHostedCheckoutPayment(ctx, expectation)).toEqual({
		status: "review",
		reason: "provider_unavailable",
	});
});

test("propagates provider failures so callers can retry them", async () => {
	registerPaymentProvider({
		...createMockPaymentProvider({ id: expectation.providerId }),
		async getPaymentStatus() {
			throw new Error("provider timeout");
		},
	});
	await expect(verifyHostedCheckoutPayment(ctx, expectation)).rejects.toThrow("provider timeout");
});
