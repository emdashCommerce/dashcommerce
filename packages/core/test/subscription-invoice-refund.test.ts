import { expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import type { RouteContext } from "emdash";
import { adminApiRoutes } from "../src/routes/admin-api";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

it("records a verified Stripe renewal refund once and ignores stale or unrelated observations", async () => {
	const secret = "stripe-invoice-refund-fixture";
	const { ctx, getCol } = makeRouteContext({
		"settings:stripeSecretKey": "sk_test_invoice_refund",
		"settings:stripeWebhookSecret": secret,
	});
	const timestamp = Math.floor(Date.now() / 1000);
	const send = async (id: string, type: string, data: unknown, created = timestamp) => {
		const raw = JSON.stringify({ id, type, created, data: { object: data } });
		const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
		return deliverWebhook(ctx, raw, { "stripe-signature": `t=${timestamp},v1=${signature}` });
	};
	getCol("subscriptions").set("sub-local", {
		id: "sub-local",
		stripeSubscriptionId: "sub_remote",
		status: "active",
	});
	const invoice = {
		id: "in_renewal",
		subscription: "sub_remote",
		payment_intent: "pi_renewal",
		status: "paid",
		currency: "usd",
		amount_due: 2000,
		amount_paid: 2000,
		attempt_count: 1,
		billing_reason: "subscription_cycle",
	};
	expect((await send("evt_invoice_paid", "invoice.paid", invoice)).status).toBe(200);
	expect(getCol("subscription_invoices").size).toBe(1);
	const [invoiceId] = getCol("subscription_invoices").keys();
	const refund = { id: "re_renewal", payment_intent: "pi_renewal", amount: 800, currency: "usd" };
	expect(
		(await send("evt_confirmed", "refund.updated", { ...refund, status: "succeeded" })).status,
	).toBe(200);
	expect(
		(await send("evt_confirmed", "refund.updated", { ...refund, status: "succeeded" })).status,
	).toBe(200);
	expect(
		(await send("evt_pending", "refund.created", { ...refund, status: "pending" }, timestamp - 60))
			.status,
	).toBe(200);
	expect(
		(
			await send("evt_other", "refund.updated", {
				...refund,
				id: "re_unrelated",
				payment_intent: "pi_unrelated",
				status: "succeeded",
			})
		).status,
	).toBe(200);

	const response = await adminApiRoutes["admin/subscription-invoice/refunds"].handler(
		{ request: new Request(`https://example.test/refunds?invoiceId=${invoiceId}`) } as RouteContext,
		ctx,
	);
	expect(await response.json()).toEqual({
		refunds: [
			{
				providerRefundId: "re_renewal",
				amount: { amount: 800, currency: "USD" },
				status: "succeeded",
			},
		],
		refundedTotal: { amount: 800, currency: "USD" },
	});
	expect(getCol("refunds").size).toBe(0);
	expect(getCol("orders").size).toBe(0);
	expect(getCol("subscription_invoices").get(invoiceId!)?.status).toBe("paid");
});

it("keeps a refund that arrives before a current-API renewal invoice", async () => {
	const secret = "stripe-invoice-refund-fixture";
	const requests: string[] = [];
	const { ctx, getCol } = makeRouteContext(
		{
			"settings:stripeSecretKey": "sk_test_invoice_refund",
			"settings:stripeWebhookSecret": secret,
		},
		async (url) => {
			requests.push(url);
			return Response.json({
				data: [
					{ status: "paid", payment: { type: "payment_intent", payment_intent: "pi_renewal" } },
				],
			});
		},
	);
	const timestamp = Math.floor(Date.now() / 1000);
	const send = async (id: string, type: string, data: unknown) => {
		const raw = JSON.stringify({ id, type, created: timestamp, data: { object: data } });
		const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
		return deliverWebhook(ctx, raw, { "stripe-signature": `t=${timestamp},v1=${signature}` });
	};
	getCol("subscriptions").set("sub-local", {
		id: "sub-local",
		stripeSubscriptionId: "sub_remote",
		status: "active",
	});
	const refund = {
		id: "re_early",
		payment_intent: "pi_renewal",
		amount: 800,
		currency: "usd",
		status: "succeeded",
	};
	expect((await send("evt_early", "refund.created", refund)).status).toBe(200);
	expect((await send("evt_early", "refund.created", refund)).status).toBe(200);
	expect(
		(await send("evt_invalid", "refund.created", { ...refund, id: "re_invalid", amount: 5000 }))
			.status,
	).toBe(200);
	const invoice = {
		id: "in_renewal",
		parent: { type: "subscription_details", subscription_details: { subscription: "sub_remote" } },
		status: "paid",
		currency: "usd",
		amount_due: 2000,
		amount_paid: 2000,
		attempt_count: 1,
		billing_reason: "subscription_cycle",
	};
	expect((await send("evt_invoice", "invoice.paid", invoice)).status).toBe(200);
	expect(
		requests.some(
			(url) => url.includes("/invoice_payments?") && url.includes("invoice=in_renewal"),
		),
	).toBe(true);
	const [invoiceId] = getCol("subscription_invoices").keys();
	expect(getCol("subscription_invoices").get(invoiceId!)?.stripePaymentIntentId).toBe("pi_renewal");
	const response = await adminApiRoutes["admin/subscription-invoice/refunds"].handler(
		{ request: new Request(`https://example.test/refunds?invoiceId=${invoiceId}`) } as RouteContext,
		ctx,
	);
	expect(await response.json()).toEqual({
		refunds: [
			{
				providerRefundId: "re_early",
				amount: { amount: 800, currency: "USD" },
				status: "succeeded",
			},
		],
		refundedTotal: { amount: 800, currency: "USD" },
	});
});

it("records a renewal invoice without its payment link when Stripe denies invoice read access", async () => {
	const secret = "stripe-invoice-refund-fixture";
	const requests: string[] = [];
	const { ctx, getCol, logs } = makeRouteContext(
		{
			"settings:stripeSecretKey": "sk_test_invoice_refund",
			"settings:stripeWebhookSecret": secret,
		},
		async (url) => {
			requests.push(url);
			return Response.json({ error: { message: "Insufficient permissions" } }, { status: 403 });
		},
	);
	const sentEmails: unknown[] = [];
	Object.assign(ctx, {
		email: {
			async send(message: unknown) {
				sentEmails.push(message);
			},
		},
	});
	getCol("customers").set("customer-local", {
		id: "customer-local",
		email: "member@example.com",
	});
	getCol("subscriptions").set("sub-local", {
		id: "sub-local",
		stripeSubscriptionId: "sub_remote",
		customerId: "customer-local",
		status: "active",
		currentPeriodStart: "2025-01-01T00:00:00.000Z",
		currentPeriodEnd: "2025-02-01T00:00:00.000Z",
	});
	const timestamp = Math.floor(Date.now() / 1000);
	const raw = JSON.stringify({
		id: "evt_invoice_forbidden",
		type: "invoice.paid",
		created: timestamp,
		data: {
			object: {
				id: "in_forbidden",
				subscription: "sub_remote",
				status: "paid",
				currency: "usd",
				amount_due: 2000,
				amount_paid: 2000,
				attempt_count: 1,
				billing_reason: "subscription_cycle",
				period_start: 1760000000,
				period_end: 1762678400,
			},
		},
	});
	const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
	const response = await deliverWebhook(ctx, raw, {
		"stripe-signature": `t=${timestamp},v1=${signature}`,
	});

	expect(response.status).toBe(200);
	expect(requests).toHaveLength(1);
	expect(requests[0]).toContain("/invoice_payments?");
	const [invoiceId] = getCol("subscription_invoices").keys();
	expect(getCol("subscription_invoices").get(invoiceId!)?.stripePaymentIntentId).toBeUndefined();
	expect(getCol("subscriptions").get("sub-local")?.currentPeriodEnd).toBe(
		new Date(1762678400 * 1000).toISOString(),
	);
	expect(sentEmails).toHaveLength(1);
	expect(logs.some((entry) => entry.msg === "Paid renewal invoice has no PaymentIntent")).toBe(
		true,
	);
});

it("retries an invoice event if resolving its payment fails", async () => {
	const secret = "stripe-invoice-refund-fixture";
	let calls = 0;
	const { ctx, getCol } = makeRouteContext(
		{
			"settings:stripeSecretKey": "sk_test_invoice_refund",
			"settings:stripeWebhookSecret": secret,
		},
		async () => {
			calls++;
			if (calls === 1)
				return Response.json({ error: { message: "Stripe unavailable" } }, { status: 503 });
			return Response.json({
				data: [{ status: "paid", payment: { type: "payment_intent", payment_intent: "pi_retry" } }],
			});
		},
	);
	getCol("subscriptions").set("sub-local", {
		id: "sub-local",
		stripeSubscriptionId: "sub_remote",
		status: "active",
	});
	const timestamp = Math.floor(Date.now() / 1000);
	const raw = JSON.stringify({
		id: "evt_invoice_retry",
		type: "invoice.paid",
		created: timestamp,
		data: {
			object: {
				id: "in_retry",
				subscription: "sub_remote",
				status: "paid",
				currency: "usd",
				amount_due: 2000,
				amount_paid: 2000,
				attempt_count: 1,
				billing_reason: "subscription_cycle",
			},
		},
	});
	const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
	const headers = { "stripe-signature": `t=${timestamp},v1=${signature}` };
	expect((await deliverWebhook(ctx, raw, headers)).status).toBe(500);
	expect(getCol("subscription_invoices").size).toBe(0);
	expect((await deliverWebhook(ctx, raw, headers)).status).toBe(200);
	expect([...getCol("subscription_invoices").values()][0]?.stripePaymentIntentId).toBe("pi_retry");
});

it("falls back to the legacy invoice PaymentIntent only when invoice payments are unavailable", async () => {
	const { invoicePaymentIntentId } = await import("../src/stripe/subscriptions");
	const paths: string[] = [];
	const { ctx } = makeRouteContext({}, async (url) => {
		paths.push(url);
		if (url.includes("/invoice_payments?"))
			return Response.json({ error: { message: "Not available" } }, { status: 404 });
		return Response.json({ payment_intent: "pi_legacy" });
	});
	expect(await invoicePaymentIntentId(ctx, "in_legacy", { secretKey: "sk_test" })).toBe(
		"pi_legacy",
	);
	expect(paths).toHaveLength(2);
});
