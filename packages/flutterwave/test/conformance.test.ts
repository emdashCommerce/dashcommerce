/**
 * Flutterwave against the experimental PaymentProvider conformance kit.
 *
 * If a check fails, this file records it as a known gap. Provider code is
 * not changed here.
 */

import { getPaymentProvider, resetPaymentProviders } from "@dashcommerce/core/payment-provider";
import { describePaymentProviderConformance } from "../../core/test/helpers/payment-provider-conformance";
import { registerFlutterwaveProvider } from "../src/index";
import { flutterwavePaymentProvider } from "../src/provider";

const SECRET_KEY = "FLWSECK_TEST-conformance123456-X";
const SECRET_HASH = "flw-conformance-secret-hash";
const DRAFT_ID = "0123456789abcdef0123456789abcdef";
const TX_REF = `dc-${DRAFT_ID}`;
const TRANSACTION_ID = "908790";

const WEBHOOK_BODY = JSON.stringify({
	event: "charge.completed",
	"event.type": "CARD_TRANSACTION",
	data: {
		id: 908790,
		tx_ref: TX_REF,
		flw_ref: "FLW-MOCK-CONFORMANCE",
		amount: 25,
		currency: "KES",
		charged_amount: 25,
		status: "successful",
		payment_type: "card",
		customer: { email: "conformance@example.com" },
		meta: { orderDraftId: DRAFT_ID },
	},
});

function flutterwaveOk(data: unknown, meta?: unknown): Response {
	return new Response(
		JSON.stringify({ status: "success", message: "ok", data, ...(meta ? { meta } : {}) }),
		{
			status: 200,
			headers: { "Content-Type": "application/json" },
		},
	);
}

describePaymentProviderConformance("PaymentProvider conformance (Flutterwave)", () => ({
	createProvider: () => flutterwavePaymentProvider,
	credentials: { secretKey: SECRET_KEY, webhookSecret: SECRET_HASH },
	paymentReference: TRANSACTION_ID,
	checkoutInput: { currency: "KES", amount: 2500 },
	webhook: {
		rawBody: WEBHOOK_BODY,
		secret: SECRET_HASH,
		sign: (_rawBody, secret) => secret,
	},
	respond: ({ url, method }) => {
		const parsed = new URL(url);
		if (parsed.pathname === "/v3/payments") {
			return flutterwaveOk({
				link: "https://checkout.flutterwave.com/v3/hosted/pay/conformance",
			});
		}
		if (parsed.pathname === "/v3/transactions/verify_by_reference") {
			return flutterwaveOk({
				id: Number(TRANSACTION_ID),
				tx_ref: parsed.searchParams.get("tx_ref") ?? TX_REF,
				amount: 25,
				currency: "KES",
				status: "successful",
			});
		}
		if (parsed.pathname === `/v3/transactions/${TRANSACTION_ID}/verify`) {
			return flutterwaveOk({
				id: Number(TRANSACTION_ID),
				tx_ref: TX_REF,
				amount: 25,
				currency: "KES",
				status: "successful",
			});
		}
		if (parsed.pathname === "/v3/refunds") {
			return flutterwaveOk([], { page_info: { total_pages: 1 } });
		}
		if (parsed.pathname === `/v3/transactions/${TRANSACTION_ID}/refund`) {
			return flutterwaveOk({
				id: 8612,
				transaction_id: Number(TRANSACTION_ID),
				amount_refunded: 25,
				currency: "KES",
				status: "successful",
			});
		}
		if (parsed.pathname === "/v3/payments/link/disable" && method === "POST") {
			return flutterwaveOk(true);
		}
		if (parsed.pathname === "/v3/payment-plans/4242/cancel" && method === "PUT") {
			return flutterwaveOk({ id: 4242, status: "cancelled" });
		}
		throw new Error(`Flutterwave conformance fixture has no response for ${method} ${url}`);
	},
	subscriptions: {
		action: { providerSubscriptionId: "4242" },
		webhookBodies: [
			JSON.stringify({
				event: "subscription.cancelled",
				data: { id: 777, status: "cancelled", plan: { id: 4242 } },
			}),
		],
	},
	cancelCheckout: {
		checkoutReference: TX_REF,
		checkoutUrl: "https://checkout.flutterwave.com/v3/hosted/pay/conformance",
		orderDraftId: DRAFT_ID,
	},
	registry: {
		register: () => {
			registerFlutterwaveProvider();
		},
		get: getPaymentProvider,
	},
	resetRegistry: () => {
		resetPaymentProviders();
		registerFlutterwaveProvider();
	},
}));
