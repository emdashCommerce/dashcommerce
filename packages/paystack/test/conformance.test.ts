/**
 * Paystack against the experimental PaymentProvider conformance kit.
 *
 * If a check fails, this file records it as a known gap. Provider code is
 * not changed here.
 */

import { createHmac } from "node:crypto";
import { getPaymentProvider, resetPaymentProviders } from "@dashcommerce/core/payment-provider";
import { describePaymentProviderConformance } from "../../core/test/helpers/payment-provider-conformance";
import { registerPaystackProvider } from "../src/index";
import { paystackPaymentProvider } from "../src/provider";

const SECRET_KEY = "sk_test_conformance123456";
const WEBHOOK_SECRET = "whsec_conformance123456";
const DRAFT_ID = "0123456789abcdef0123456789abcdef";
const REFERENCE = `dc-${DRAFT_ID}`;

const WEBHOOK_BODY = JSON.stringify({
	event: "charge.success",
	data: {
		id: 99887766,
		reference: REFERENCE,
		amount: 2500,
		currency: "KES",
		status: "success",
		customer: { email: "conformance@example.com" },
		metadata: { orderDraftId: DRAFT_ID },
	},
});

function paystackOk(data: unknown, meta?: Record<string, unknown>): Response {
	return new Response(
		JSON.stringify({ status: true, message: "ok", data, ...(meta ? { meta } : {}) }),
		{
			status: 200,
			headers: { "Content-Type": "application/json" },
		},
	);
}

/** A dispute webhook, so the kit also checks the `dispute.updated` shape. */
const DISPUTE_BODY = JSON.stringify({
	event: "charge.dispute.create",
	data: {
		id: 4455,
		status: "awaiting-merchant-feedback",
		resolution: null,
		refund_amount: 2500,
		currency: "KES",
		dueAt: "2026-12-01T09:00:00.000Z",
		category: "chargeback",
		transaction: { id: 99887766, reference: REFERENCE, amount: 2500, currency: "KES" },
	},
});

const options = (rawBody: string) => ({
	createProvider: () => paystackPaymentProvider,
	credentials: { secretKey: SECRET_KEY, webhookSecret: WEBHOOK_SECRET },
	paymentReference: REFERENCE,
	checkoutInput: { currency: "KES", amount: 2500 },
	webhook: {
		rawBody,
		secret: WEBHOOK_SECRET,
		sign: (rawBody, secret) => {
			const t = Math.floor(Date.now() / 1000);
			const v1 = createHmac("sha512", secret).update(`${t}.${rawBody}`).digest("hex");
			return `t=${t},v1=whk_test:${v1}`;
		},
		headers: (signatureHeader) => new Headers({ "paystack-signature": signatureHeader }),
	},
	respond: ({ url, method, body }) => {
		const parsed = new URL(url);
		if (parsed.pathname === "/transaction/initialize") {
			const reference =
				body && typeof body === "object" && "reference" in body
					? String((body as { reference: string }).reference)
					: REFERENCE;
			return paystackOk({
				authorization_url: "https://checkout.paystack.com/conformance",
				access_code: "conformance",
				reference,
			});
		}
		if (parsed.pathname.startsWith("/transaction/verify/")) {
			return paystackOk({
				id: 1001,
				reference: decodeURIComponent(parsed.pathname.split("/").pop() ?? REFERENCE),
				amount: 2500,
				currency: "KES",
				status: "success",
			});
		}
		if (parsed.pathname === "/refund" && method === "GET") {
			return paystackOk([], { pageCount: 1 });
		}
		if (parsed.pathname === "/refund") {
			return paystackOk({
				id: 2002,
				status: "processed",
				amount: 2500,
				currency: "KES",
			});
		}
		throw new Error(`Paystack conformance fixture has no response for ${method} ${url}`);
	},
	registry: {
		register: () => {
			registerPaystackProvider();
		},
		get: getPaymentProvider,
	},
	resetRegistry: () => {
		resetPaymentProviders();
		registerPaystackProvider();
	},
	knownGaps: {
		// formatAmount always divides by 100, including for zero-decimal
		// currencies such as JPY. Recorded here; not fixed in this step.
		formatAmountZeroDecimal:
			"Paystack formatAmount hard-codes /100, so JPY 1000 formats as JPY 10.00",
	},
});

describePaymentProviderConformance("PaymentProvider conformance (Paystack)", () =>
	options(WEBHOOK_BODY),
);

describePaymentProviderConformance("PaymentProvider conformance (Paystack, dispute webhook)", () =>
	options(DISPUTE_BODY),
);
