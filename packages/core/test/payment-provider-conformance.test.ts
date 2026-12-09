/**
 * Runs the experimental PaymentProvider conformance kit against the in-memory
 * mock. Real adapters (Paystack, Flutterwave) live in their own packages.
 */

import {
	createMockPaymentProvider,
	getPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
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
