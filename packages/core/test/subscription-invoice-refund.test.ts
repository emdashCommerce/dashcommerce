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
