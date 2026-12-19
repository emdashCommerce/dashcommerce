/**
 * Paystack against the experimental PaymentProvider conformance kit.
 *
 * If a check fails, this file records it as a known gap. Provider code is
 * not changed here.
 */

import { createHmac } from "node:crypto";
import { getPaymentProvider, resetPaymentProviders } from "@dashcommerce/core/payment-provider";
import {
	type PaymentProviderConformanceHttpRequest,
	describePaymentProviderConformance,
} from "../../core/test/helpers/payment-provider-conformance";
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

const PLAN_CODE = "PLN_conformance";
const SUB_CODE = "SUB_conformance";

const SUBSCRIPTION_BODIES = [
	// subscription.create names the plan (core's id) and the SUB_ code.
	JSON.stringify({
		event: "subscription.create",
		data: {
			subscription_code: SUB_CODE,
			email_token: "tok_conformance",
			status: "active",
			next_payment_date: "2027-01-12T09:00:00.000Z",
			plan: { plan_code: PLAN_CODE, interval: "monthly" },
		},
	}),
	// invoice.payment_failed names only the subscription, not the plan.
	JSON.stringify({
		event: "invoice.payment_failed",
		data: {
			invoice_code: "INV_conformance",
			paid: false,
			subscription: {
				subscription_code: SUB_CODE,
				email_token: "tok_conformance",
				status: "attention",
				next_payment_date: "2027-01-12T09:00:00.000Z",
			},
		},
	}),
];

function paystackOk(data: unknown, meta?: Record<string, unknown>): Response {
	return new Response(
		JSON.stringify({ status: true, message: "ok", data, ...(meta ? { meta } : {}) }),
		{
			status: 200,
			headers: { "Content-Type": "application/json" },
		},
	);
}

const TRIAL_PLAN = "PLN_trial_conformance";
const TRIAL_ENDS_AT = "2027-01-12T09:00:00.000Z";

/**
 * Paystack for the free-trial check. It remembers subscriptions, so a second
 * start on the same card check finds the first one instead of creating it.
 */
function trialPaystack() {
	const subscriptions: Array<Record<string, unknown>> = [];
	return ({ url, method, body }: { url: string; method: string; body?: unknown }): Response => {
		const parsed = new URL(url);
		if (parsed.pathname === "/plan" && method === "POST") {
			return paystackOk({ id: 77, plan_code: TRIAL_PLAN });
		}
		if (parsed.pathname === "/transaction/initialize") {
			const sent = body as { reference?: string; amount?: number; plan?: string };
			if (sent.plan) throw new Error("a card check must not be initialised on a plan");
			return paystackOk({
				authorization_url: "https://checkout.paystack.com/conformance-trial",
				access_code: "conformance-trial",
				reference: sent.reference ?? REFERENCE,
			});
		}
		if (parsed.pathname.startsWith("/transaction/verify/")) {
			const reference = decodeURIComponent(parsed.pathname.split("/").pop() ?? "");
			return paystackOk({
				id: 1003,
				reference,
				amount: 1000,
				currency: "KES",
				status: "success",
				channel: "card",
				metadata: { trialPlanCode: TRIAL_PLAN },
				customer: { customer_code: "CUS_conformance", email: "conformance@example.com" },
				authorization: {
					authorization_code: "AUTH_conformance",
					reusable: reference !== "ref_check_not_reusable",
					channel: "card",
				},
			});
		}
		if (parsed.pathname === `/plan/${TRIAL_PLAN}`) {
			return paystackOk({ id: 77, plan_code: TRIAL_PLAN });
		}
		if (parsed.pathname === "/subscription" && method === "GET") {
			return paystackOk(subscriptions);
		}
		if (parsed.pathname === "/subscription" && method === "POST") {
			const sent = body as { start_date: string };
			const row = {
				subscription_code: `SUB_trial_${subscriptions.length + 1}`,
				email_token: `tok_trial_${subscriptions.length + 1}`,
				status: "active",
				payments_count: 0,
				next_payment_date: sent.start_date,
				plan: { plan_code: TRIAL_PLAN, interval: "monthly", currency: "KES", amount: 2500 },
			};
			subscriptions.push(row);
			return paystackOk(row);
		}
		throw new Error(`Paystack trial fixture has no response for ${method} ${url}`);
	};
}

function respond({ url, method, body }: PaymentProviderConformanceHttpRequest): Response {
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
	if (parsed.pathname === "/subscription/disable") {
		return paystackOk({});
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
	respond,
	// Paystack answers a refund below its minimum with a readable 400.
	refundRefusal: (request) =>
		request.method === "POST" && new URL(request.url).pathname === "/refund"
			? new Response(
					JSON.stringify({
						status: false,
						message: "The minimum amount you may send in a single refund at this time is: KES5.00",
					}),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				)
			: respond(request),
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
	subscriptions: {
		action: {
			providerSubscriptionId: PLAN_CODE,
			providerSubscriptionRef: SUB_CODE,
			providerSubscriptionToken: "tok_conformance",
		},
		webhookBodies: SUBSCRIPTION_BODIES,
		// Paystack takes one subscription per order.
		refusedCheckoutInput: {
			mode: "subscription",
			lineItems: [
				{
					name: "Monthly box",
					amount: 2500,
					currency: "KES",
					quantity: 1,
					recurring: { interval: "month", intervalCount: 1 },
				},
				{
					name: "Weekly box",
					amount: 1000,
					currency: "KES",
					quantity: 1,
					recurring: { interval: "week", intervalCount: 1 },
				},
			],
		},
	},
	subscriptionTrials: {
		respond: trialPaystack(),
		checkoutInput: { currency: "KES", amount: 2500 },
		start: {
			paymentReference: "ref_check_ok",
			trialEndsAt: TRIAL_ENDS_AT,
			customerEmail: "conformance@example.com",
			currency: "KES",
		},
		notPossible: {
			paymentReference: "ref_check_not_reusable",
			trialEndsAt: TRIAL_ENDS_AT,
			customerEmail: "conformance@example.com",
			currency: "KES",
		},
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
