/**
 * Providers report disputes (chargebacks) as a normalised `dispute.updated`
 * event. Core records the dispute on the order, emails the store's admins
 * once per new open dispute, and counts a lost one like a refund.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import { applyPendingDisputes } from "../src/orders/dispute";
import {
	type NormalizedPaymentEvent,
	type PaymentProvider,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
	stripePaymentProvider,
} from "../src/payment-provider";
import type { IntegrationEvent, Order, Refund } from "../src/types";
import { deliverWebhook, makeRouteContext, startCheckout } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const settings = {
	"settings:paymentProvider": "acme",
	"settings:checkoutMode": "hosted",
	"settings:acmeSecretKey": "acme-key",
	"settings:acmeWebhookSecret": "test-secret",
};
const headers = { "x-acme-signature": "signed" };

interface DisputeBody {
	type: "dispute";
	id: string;
	disputeId: string;
	paymentReference: string;
	status: "open" | "won" | "lost";
	amount: number;
	providerId?: string;
}

/** Mock provider that also reports disputes. */
function acme(): PaymentProvider {
	const base = createMockPaymentProvider({ id: "acme" });
	return {
		...base,
		label: "Acme Pay",
		parseWebhookEvent(raw): NormalizedPaymentEvent {
			const event = JSON.parse(raw) as DisputeBody | { type: string };
			if (event.type === "dispute") {
				const d = event as DisputeBody;
				return {
					type: "dispute.updated",
					providerId: d.providerId ?? "acme",
					providerEventId: d.id,
					providerDisputeId: d.disputeId,
					paymentReference: d.paymentReference,
					status: d.status,
					amount: d.amount,
					currency: "KES",
					reason: "fraudulent",
					dueAt: "2026-12-01T09:00:00.000Z",
					raw: event,
				};
			}
			return base.parseWebhookEvent(raw);
		},
	};
}

/** A shop with acme registered, one checkout started and nothing paid yet. */
async function shopWithCheckout() {
	registerPaymentProvider(acme());
	const { ctx, getCol, kvStore, logs } = makeRouteContext(settings);
	const sent: Array<{ to: string; subject: string; text: string }> = [];
	Object.assign(ctx, {
		email: { send: async (m: { to: string; subject: string; text: string }) => sent.push(m) },
		users: {
			list: async (opts?: { role?: number }) => ({
				items:
					opts?.role === 50
						? [{ id: "u1", email: "owner@example.com", name: null, role: 50, createdAt: "" }]
						: [],
			}),
		},
	});
	const draftId = await startCheckout(ctx, `sess_${Math.random()}`);
	const reference = `pay_${draftId}`;
	return { ctx: ctx as PluginContext, getCol, kvStore, logs, sent, draftId, reference };
}

function chargeSucceeded(draftId: string, reference: string): string {
	return JSON.stringify({
		id: `evt_${draftId}`,
		type: "charge.succeeded",
		orderDraftId: draftId,
		paymentReference: reference,
		amount: 150000,
		currency: "KES",
	});
}

async function paidOrder() {
	const shop = await shopWithCheckout();
	const paid = await deliverWebhook(
		shop.ctx,
		chargeSucceeded(shop.draftId, shop.reference),
		headers,
	);
	expect(paid.status).toBe(200);
	const order = Array.from(shop.getCol("orders").values())[0] as unknown as Order;
	shop.sent.length = 0; // drop the customer's order receipt
	return { ...shop, order };
}

function dispute(
	reference: string,
	eventId: string,
	status: DisputeBody["status"],
	extra: Partial<DisputeBody> = {},
): string {
	return JSON.stringify({
		type: "dispute",
		id: eventId,
		disputeId: "dp_1",
		paymentReference: reference,
		status,
		amount: 150000,
		...extra,
	});
}

function orderRow(getCol: (n: string) => Map<string, Record<string, unknown>>, id: string) {
	return getCol("orders").get(id) as unknown as Order;
}

describe("dispute.updated", () => {
	it("records an open dispute on the order and emails the admins once", async () => {
		const { ctx, getCol, sent, order, reference } = await paidOrder();
		const res = await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		expect(res.status).toBe(200);
		expect(((await res.json()) as { dispute?: string }).dispute).toBe("opened");

		const after = orderRow(getCol, order.id);
		expect(after.disputes).toHaveLength(1);
		expect(after.disputes?.[0]).toMatchObject({
			providerId: "acme",
			providerDisputeId: "dp_1",
			status: "open",
			amount: { amount: 150000, currency: "KES" },
			dueAt: "2026-12-01T09:00:00.000Z",
		});
		expect(after.refundedTotal.amount).toBe(0);
		expect(after.paymentStatus).toBe("paid");

		expect(sent).toHaveLength(1);
		expect(sent[0]?.to).toBe("owner@example.com");
		expect(sent[0]?.subject).toContain(order.orderNumber);
		expect(sent[0]?.text).toContain("Acme Pay dashboard");
		expect(sent[0]?.text).toContain("Don't ship");

		// A later update to the same dispute does not email again.
		await deliverWebhook(ctx, dispute(reference, "evt_d2", "open"), headers);
		expect(sent).toHaveLength(1);
		expect(orderRow(getCol, order.id).disputes).toHaveLength(1);
	});

	it("skips a repeat delivery of the same event", async () => {
		const { ctx, sent, reference } = await paidOrder();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		const again = await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		expect(again.status).toBe(200);
		expect(((await again.json()) as { duplicate?: boolean }).duplicate).toBe(true);
		expect(sent).toHaveLength(1);
	});

	it("counts a lost dispute like a refund, once", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		await deliverWebhook(ctx, dispute(reference, "evt_d2", "lost"), headers);
		await deliverWebhook(ctx, dispute(reference, "evt_d3", "lost"), headers);

		const after = orderRow(getCol, order.id);
		expect(after.disputes?.[0]?.status).toBe("lost");
		expect(after.refundedTotal.amount).toBe(150000);
		expect(after.paymentStatus).toBe("refunded");
		const refunds = Array.from(getCol("refunds").values()) as unknown as Refund[];
		expect(refunds).toHaveLength(1);
		expect(refunds[0]?.reason).toBe("Dispute lost");
		// Extensions see it like any recorded refund, once.
		const events = Array.from(
			getCol("integration_events").values(),
		) as unknown as IntegrationEvent[];
		const refunded = events.filter((e) => e.type === "order.refunded");
		expect(refunded).toHaveLength(1);
		expect(refunded[0]?.payload).toMatchObject({
			refundId: refunds[0]?.id,
			status: "refunded",
			paymentStatus: "refunded",
			providerDisputeId: "dp_1",
		});
	});

	it("counts a loss on retry when the first delivery stored it but failed to count it", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		// As if the first delivery wrote the lost dispute, then failed before the refund row.
		getCol("orders").set(order.id, {
			...orderRow(getCol, order.id),
			disputes: [
				{
					providerId: "acme",
					providerDisputeId: "dp_1",
					status: "lost",
					amount: { currency: "KES", amount: 150000 },
					openedAt: "2026-11-01T00:00:00.000Z",
					updatedAt: "2026-11-01T00:00:00.000Z",
				},
			],
		});
		await deliverWebhook(ctx, dispute(reference, "evt_retry", "lost"), headers);
		const after = orderRow(getCol, order.id);
		expect(after.refundedTotal.amount).toBe(150000);
		expect(after.paymentStatus).toBe("refunded");
		expect(getCol("refunds").size).toBe(1);
	});

	it("adds the refund row on retry when the first delivery counted the loss, without counting it twice", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		// As if the first delivery wrote the order's new totals, then failed before the refund row.
		getCol("orders").set(order.id, {
			...orderRow(getCol, order.id),
			status: "refunded",
			paymentStatus: "refunded",
			refundedTotal: { currency: "KES", amount: 150000 },
			metadata: {
				countedDisputeRefunds: {
					"dispute:acme:dp_1": { amount: 150000, statusBefore: "processing" },
				},
			},
			disputes: [
				{
					providerId: "acme",
					providerDisputeId: "dp_1",
					status: "lost",
					amount: { currency: "KES", amount: 150000 },
					openedAt: "2026-11-01T00:00:00.000Z",
					updatedAt: "2026-11-01T00:00:00.000Z",
				},
			],
		});
		await deliverWebhook(ctx, dispute(reference, "evt_retry", "lost"), headers);
		expect(orderRow(getCol, order.id).refundedTotal.amount).toBe(150000);
		const refunds = Array.from(getCol("refunds").values()) as unknown as Refund[];
		expect(refunds).toHaveLength(1);
		expect(refunds[0]).toMatchObject({
			amount: { currency: "KES", amount: 150000 },
			orderStatusBefore: "processing",
		});
	});

	it("asks the provider to retry when the alert email fails, and sends it on the retry", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		let emailUp = false;
		const sent: unknown[] = [];
		Object.assign(ctx, {
			email: {
				send: async (m: unknown) => {
					if (!emailUp) throw new Error("mail is down");
					sent.push(m);
				},
			},
		});
		const first = await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		expect(first.status).toBe(500);
		expect(orderRow(getCol, order.id).disputes?.[0]).toMatchObject({
			status: "open",
			alertPending: true,
		});

		emailUp = true;
		const retry = await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		expect(retry.status).toBe(200);
		expect(sent).toHaveLength(1);
		expect(orderRow(getCol, order.id).disputes?.[0]?.alertPending).toBeUndefined();

		// Sent once only: later events don't email again.
		await deliverWebhook(ctx, dispute(reference, "evt_d2", "lost"), headers);
		expect(sent).toHaveLength(1);
	});

	it("sends a pending alert on a later event even after the dispute settled", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		let emailUp = false;
		const sent: unknown[] = [];
		Object.assign(ctx, {
			email: {
				send: async (m: unknown) => {
					if (!emailUp) throw new Error("mail is down");
					sent.push(m);
				},
			},
		});
		expect((await deliverWebhook(ctx, dispute(reference, "evt_d1", "lost"), headers)).status).toBe(
			500,
		);
		emailUp = true;
		expect((await deliverWebhook(ctx, dispute(reference, "evt_d2", "lost"), headers)).status).toBe(
			200,
		);
		expect(sent).toHaveLength(1);
		const after = orderRow(getCol, order.id);
		expect(after.disputes?.[0]?.alertPending).toBeUndefined();
		expect(after.refundedTotal.amount).toBe(150000);
		expect(getCol("refunds").size).toBe(1);
	});

	it("caps a lost dispute at what is still refundable", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "lost", { amount: 999999 }), headers);
		expect(orderRow(getCol, order.id).refundedTotal.amount).toBe(150000);
	});

	it("leaves the totals alone when the dispute is won", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		await deliverWebhook(ctx, dispute(reference, "evt_d2", "won"), headers);
		const after = orderRow(getCol, order.id);
		expect(after.disputes?.[0]?.status).toBe("won");
		expect(after.refundedTotal.amount).toBe(0);
		expect(after.paymentStatus).toBe("paid");
		expect(getCol("refunds").size).toBe(0);
	});

	it("never moves a settled dispute back", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "won"), headers);
		await deliverWebhook(ctx, dispute(reference, "evt_d2", "open"), headers);
		expect(orderRow(getCol, order.id).disputes?.[0]?.status).toBe("won");
	});

	it("ignores a dispute for an order another provider took", async () => {
		const { ctx, getCol, sent, order, reference } = await paidOrder();
		getCol("orders").set(order.id, { ...orderRow(getCol, order.id), providerId: "stripe" });
		const res = await deliverWebhook(ctx, dispute(reference, "evt_d1", "lost"), headers);
		expect(res.status).toBe(200);
		expect(orderRow(getCol, order.id).disputes).toBeUndefined();
		expect(orderRow(getCol, order.id).refundedTotal.amount).toBe(0);
		expect(sent).toHaveLength(0);
	});

	it("marks a dispute for an unknown payment as an orphan", async () => {
		const { ctx, getCol, kvStore, sent, order } = await paidOrder();
		const res = await deliverWebhook(ctx, dispute("pay_unknown", "evt_d1", "open"), headers);
		expect(res.status).toBe(200);
		expect(((await res.json()) as { orphan?: boolean }).orphan).toBe(true);
		expect(sent).toHaveLength(0);
		// Kept in case its order turns up, but applied to nothing.
		expect(kvStore.has("dispute:pending:acme:pay_unknown")).toBe(true);
		expect(orderRow(getCol, order.id).disputes).toBeUndefined();
	});
});

describe("dispute.updated follow-ups", () => {
	it("records the provider's label on the dispute for the admin", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		expect(orderRow(getCol, order.id).disputes?.[0]?.providerLabel).toBe("Acme Pay");
	});

	it("emails the admins about a dispute first seen already lost or won", async () => {
		const lostCase = await paidOrder();
		await deliverWebhook(lostCase.ctx, dispute(lostCase.reference, "evt_l", "lost"), headers);
		expect(lostCase.sent).toHaveLength(1);
		expect(lostCase.sent[0]?.subject).toBe(`Dispute lost on order ${lostCase.order.orderNumber}`);
		expect(lostCase.sent[0]?.text).toContain("counted it as a refund");
		expect(lostCase.sent[0]?.text).not.toContain("Don't ship");

		resetPaymentProviders();
		const wonCase = await paidOrder();
		await deliverWebhook(wonCase.ctx, dispute(wonCase.reference, "evt_w", "won"), headers);
		expect(wonCase.sent).toHaveLength(1);
		expect(wonCase.sent[0]?.subject).toBe(`Dispute won on order ${wonCase.order.orderNumber}`);
		expect(wonCase.sent[0]?.text).toContain("you keep the money");
	});

	it("stops counting a lost dispute that later turns won", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		await deliverWebhook(ctx, dispute(reference, "evt_d2", "lost"), headers);
		expect(orderRow(getCol, order.id).paymentStatus).toBe("refunded");

		const res = await deliverWebhook(ctx, dispute(reference, "evt_d3", "won"), headers);
		expect(((await res.json()) as { dispute?: string }).dispute).toBe("updated");
		const after = orderRow(getCol, order.id);
		expect(after.disputes?.[0]?.status).toBe("won");
		expect(after.refundedTotal.amount).toBe(0);
		expect(after.paymentStatus).toBe("paid");
		expect(after.status).toBe(order.status);
		const refunds = Array.from(getCol("refunds").values()) as unknown as Refund[];
		expect(refunds).toHaveLength(1);
		expect(refunds[0]?.status).toBe("failed");

		// A late redelivery of the loss does not count it again.
		await deliverWebhook(ctx, dispute(reference, "evt_d4", "lost"), headers);
		expect(orderRow(getCol, order.id).refundedTotal.amount).toBe(0);
	});

	it("finishes a lost-then-won reversal on retry without subtracting twice", async () => {
		const { ctx, getCol, order, reference } = await paidOrder();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "lost"), headers);
		// As if the first "won" delivery lowered the order's totals (leaving
		// another KES 200 refund counted) and then failed before marking the
		// dispute refund row: the row still reads succeeded, the dispute lost.
		const lost = orderRow(getCol, order.id);
		getCol("orders").set(order.id, {
			...lost,
			refundedTotal: { currency: "KES", amount: 20000 },
			paymentStatus: "partially_refunded",
			metadata: { ...lost.metadata, reversedDisputeRefunds: ["dispute:acme:dp_1"] },
		});

		await deliverWebhook(ctx, dispute(reference, "evt_d2", "won"), headers);
		const after = orderRow(getCol, order.id);
		expect(after.disputes?.[0]?.status).toBe("won");
		expect(after.refundedTotal.amount).toBe(20000);
		const refunds = Array.from(getCol("refunds").values()) as unknown as Refund[];
		expect(refunds[0]?.status).toBe("failed");
	});

	it("logs that vendor shares were not taken back when a split payment's dispute is lost", async () => {
		const { ctx, getCol, logs, order, reference } = await paidOrder();
		getCol("orders").set(order.id, {
			...orderRow(getCol, order.id),
			providerSplits: {
				providerId: "acme",
				allocations: [
					{
						vendorId: "v1",
						accountReference: "ACCT_1",
						amount: { currency: "KES", amount: 100000 },
					},
				],
				capturedAt: "2026-11-01T00:00:00.000Z",
			},
		});
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "lost"), headers);
		expect(logs.some((l) => l.msg.includes("vendor shares were not taken back"))).toBe(true);
		expect(orderRow(getCol, order.id).refundedTotal.amount).toBe(150000);
	});

	it("records a dispute on a subscription renewal and alerts the admins, without touching orders", async () => {
		const { ctx, getCol, sent, order } = await paidOrder();
		getCol("customers").set("cus_1", { id: "cus_1", email: "member@example.com" });
		getCol("subscriptions").set("sub_1", {
			id: "sub_1",
			stripeSubscriptionId: "acme:plan_1",
			providerId: "acme",
			providerSubscriptionId: "plan_1",
			customerId: "cus_1",
		});
		getCol("subscription_invoices").set("inv_1", {
			id: "inv_1",
			stripeInvoiceId: "acme:ren_1",
			providerId: "acme",
			providerInvoiceId: "ren_1",
			subscriptionId: "sub_1",
			amount: { currency: "KES", amount: 150000 },
			status: "paid",
			attemptCount: 0,
			createdAt: "2026-11-01T00:00:00.000Z",
		});

		const res = await deliverWebhook(ctx, dispute("ren_1", "evt_r1", "open"), headers);
		const body = (await res.json()) as { dispute?: string; orphan?: boolean };
		expect(body.dispute).toBe("opened");
		expect(body.orphan).toBeUndefined();
		const invoice = getCol("subscription_invoices").get("inv_1") as {
			disputes?: Array<{ status: string; providerDisputeId: string }>;
		};
		expect(invoice.disputes?.[0]).toMatchObject({ status: "open", providerDisputeId: "dp_1" });
		expect(sent).toHaveLength(1);
		expect(sent[0]?.subject).toBe("Payment disputed on a subscription renewal");
		expect(sent[0]?.text).toContain("member@example.com");
		expect(sent[0]?.text).toContain("ren_1");

		await deliverWebhook(ctx, dispute("ren_1", "evt_r2", "lost"), headers);
		expect(
			(getCol("subscription_invoices").get("inv_1") as { disputes?: Array<{ status: string }> })
				.disputes?.[0]?.status,
		).toBe("lost");
		expect(getCol("refunds").size).toBe(0);
		expect(orderRow(getCol, order.id).refundedTotal.amount).toBe(0);
		expect(sent).toHaveLength(1);
	});
});

describe("dispute.updated before its order exists", () => {
	const pendingKey = (reference: string) => `dispute:pending:acme:${reference}`;

	it("applies a dispute that arrived before its order once the order is created", async () => {
		const { ctx, getCol, kvStore, sent, draftId, reference } = await shopWithCheckout();
		const early = await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		expect(early.status).toBe(200);
		expect(getCol("orders").size).toBe(0);
		expect(kvStore.has(pendingKey(reference))).toBe(true);

		const paid = await deliverWebhook(ctx, chargeSucceeded(draftId, reference), headers);
		expect(paid.status).toBe(200);
		const order = Array.from(getCol("orders").values())[0] as unknown as Order;
		expect(order.disputes).toHaveLength(1);
		expect(order.disputes?.[0]).toMatchObject({
			providerId: "acme",
			providerDisputeId: "dp_1",
			status: "open",
			amount: { amount: 150000, currency: "KES" },
		});
		const alerts = sent.filter((m) => m.to === "owner@example.com");
		expect(alerts).toHaveLength(1);
		expect(alerts[0]?.subject).toContain(order.orderNumber);
		expect(kvStore.has(pendingKey(reference))).toBe(false);

		// A redelivery of the payment event applies nothing twice.
		await deliverWebhook(ctx, chargeSucceeded(draftId, reference), headers);
		expect(sent.filter((m) => m.to === "owner@example.com")).toHaveLength(1);
	});

	it("counts an early dispute that was opened then lost once, after the order is created", async () => {
		const { ctx, getCol, kvStore, sent, draftId, reference } = await shopWithCheckout();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		await deliverWebhook(ctx, dispute(reference, "evt_d2", "lost"), headers);
		await deliverWebhook(ctx, chargeSucceeded(draftId, reference), headers);

		const order = Array.from(getCol("orders").values())[0] as unknown as Order;
		expect(order.disputes).toHaveLength(1);
		expect(order.disputes?.[0]?.status).toBe("lost");
		expect(order.refundedTotal.amount).toBe(150000);
		expect(order.paymentStatus).toBe("refunded");
		const refunds = Array.from(getCol("refunds").values()) as unknown as Refund[];
		expect(refunds).toHaveLength(1);
		expect(refunds[0]?.reason).toBe("Dispute lost");
		expect(sent.filter((m) => m.to === "owner@example.com")).toHaveLength(1);
		expect(kvStore.has(pendingKey(reference))).toBe(false);

		// A late redelivery of the loss does not count it again.
		await deliverWebhook(ctx, dispute(reference, "evt_d3", "lost"), headers);
		expect(getCol("refunds").size).toBe(1);
	});

	it("keeps an early dispute when applying it fails, without failing the order", async () => {
		const { ctx, getCol, kvStore, logs, draftId, reference } = await shopWithCheckout();
		await deliverWebhook(ctx, dispute(reference, "evt_d1", "open"), headers);
		const kv = ctx.kv as { get: (key: string) => Promise<unknown> };
		const get = kv.get;
		kv.get = async (key) => {
			if (key.startsWith("dispute:pending:")) throw new Error("KV unavailable");
			return get(key);
		};
		const paid = await deliverWebhook(ctx, chargeSucceeded(draftId, reference), headers);
		kv.get = get;
		expect(paid.status).toBe(200);
		expect(getCol("orders").size).toBe(1);
		expect(kvStore.has(pendingKey(reference))).toBe(true);
		expect(logs.some((l) => l.msg.includes("arrived before its order"))).toBe(true);

		// The next event for the dispute finishes the job.
		await deliverWebhook(ctx, dispute(reference, "evt_d2", "open"), headers);
		const order = Array.from(getCol("orders").values())[0] as unknown as Order;
		expect(order.disputes).toHaveLength(1);
		expect(order.disputes?.[0]?.status).toBe("open");
		expect(kvStore.has(pendingKey(reference))).toBe(false);
	});
});

describe("Stripe dispute mapping", () => {
	const disputeEvent = (type: string, status: string) =>
		JSON.stringify({
			id: "evt_1",
			type,
			data: {
				object: {
					id: "dp_1",
					amount: 2000,
					currency: "usd",
					payment_intent: "pi_1",
					reason: "fraudulent",
					status,
					evidence_details: { due_by: 1764579600 },
				},
			},
		});

	it("maps charge.dispute.created to an open dispute with its deadline", () => {
		const event = stripePaymentProvider.parseWebhookEvent(
			disputeEvent("charge.dispute.created", "needs_response"),
		);
		expect(event).toMatchObject({
			type: "dispute.updated",
			providerId: "stripe",
			providerEventId: "evt_1",
			providerDisputeId: "dp_1",
			paymentReference: "pi_1",
			status: "open",
			amount: 2000,
			currency: "USD",
			dueAt: new Date(1764579600 * 1000).toISOString(),
		});
	});

	it("maps charge.dispute.closed to won or lost", () => {
		const won = stripePaymentProvider.parseWebhookEvent(
			disputeEvent("charge.dispute.closed", "won"),
		);
		const lost = stripePaymentProvider.parseWebhookEvent(
			disputeEvent("charge.dispute.closed", "lost"),
		);
		expect(won).toMatchObject({ type: "dispute.updated", status: "won" });
		expect(lost).toMatchObject({ type: "dispute.updated", status: "lost" });
	});

	it("leaves a dispute with no payment intent unhandled", () => {
		const raw = JSON.parse(disputeEvent("charge.dispute.created", "needs_response"));
		raw.data.object.payment_intent = null;
		expect(stripePaymentProvider.parseWebhookEvent(JSON.stringify(raw)).type).toBe("unhandled");
	});
});

describe("Stripe disputes through the webhook route", () => {
	const whsec = "whsec_test_dispute";

	async function stripeSignature(payload: string): Promise<string> {
		const t = Math.floor(Date.now() / 1000);
		const enc = new TextEncoder();
		const key = await crypto.subtle.importKey(
			"raw",
			enc.encode(whsec),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const mac = new Uint8Array(
			await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)),
		);
		return `t=${t},v1=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
	}

	function stripeOrder(): Order {
		const usd = (amount: number) => ({ amount, currency: "USD" });
		return {
			id: "ord_stripe",
			orderNumber: "0001",
			status: "processing",
			paymentStatus: "paid",
			currency: "USD",
			total: usd(2000),
			paidTotal: usd(2000),
			refundedTotal: usd(0),
			stripePaymentIntentId: "pi_dispute",
		} as unknown as Order;
	}

	function event(id: string, type: string, status: string): string {
		return JSON.stringify({
			id,
			type,
			data: {
				object: {
					id: "dp_stripe",
					amount: 2000,
					currency: "usd",
					payment_intent: "pi_dispute",
					reason: "fraudulent",
					status,
					evidence_details: { due_by: 1764579600 },
				},
			},
		});
	}

	it("records an open Stripe dispute, then counts it when lost", async () => {
		const { ctx, getCol } = makeRouteContext({
			"settings:stripeSecretKey": "sk_test_1234567890abcdef",
			"settings:stripeWebhookSecret": whsec,
		});
		const sent: unknown[] = [];
		Object.assign(ctx, {
			email: { send: async (m: unknown) => sent.push(m) },
			users: {
				list: async () => ({
					items: [{ id: "u1", email: "owner@example.com", name: null, role: 50, createdAt: "" }],
				}),
			},
		});
		getCol("orders").set("ord_stripe", stripeOrder() as unknown as Record<string, unknown>);

		const created = event("evt_c", "charge.dispute.created", "needs_response");
		const res = await deliverWebhook(ctx, created, {
			"stripe-signature": await stripeSignature(created),
		});
		expect(res.status).toBe(200);
		expect(orderRow(getCol, "ord_stripe").disputes?.[0]?.status).toBe("open");
		expect(sent).toHaveLength(1);

		const closed = event("evt_l", "charge.dispute.closed", "lost");
		await deliverWebhook(ctx, closed, { "stripe-signature": await stripeSignature(closed) });
		const after = orderRow(getCol, "ord_stripe");
		expect(after.disputes?.[0]?.status).toBe("lost");
		expect(after.refundedTotal.amount).toBe(2000);
		expect(after.paymentStatus).toBe("refunded");
		expect(sent).toHaveLength(1);
	});

	describe("on a Stripe subscription renewal", () => {
		/** A shop with one Stripe renewal invoice stored under its `in_…` id. */
		function renewalShop(stripe: (url: URL) => Response) {
			const calls: URL[] = [];
			const { ctx, getCol } = makeRouteContext(
				{
					"settings:stripeSecretKey": "sk_test_1234567890abcdef",
					"settings:stripeWebhookSecret": whsec,
				},
				async (url) => {
					const parsed = new URL(url);
					calls.push(parsed);
					return stripe(parsed);
				},
			);
			const sent: Array<{ subject: string }> = [];
			Object.assign(ctx, {
				email: { send: async (m: { subject: string }) => sent.push(m) },
				users: {
					list: async () => ({
						items: [{ id: "u1", email: "owner@example.com", name: null, role: 50, createdAt: "" }],
					}),
				},
			});
			getCol("subscription_invoices").set("inv_local", {
				id: "inv_local",
				stripeInvoiceId: "in_renewal",
				subscriptionId: "sub_local",
				amount: { currency: "USD", amount: 2000 },
				status: "paid",
				attemptCount: 1,
				createdAt: "2026-11-01T00:00:00.000Z",
			});
			const invoiceDisputes = () =>
				(
					getCol("subscription_invoices").get("inv_local") as {
						disputes?: Array<{ status: string }>;
					}
				).disputes;
			return { ctx, calls, sent, invoiceDisputes, getCol };
		}
		const json = (body: unknown, status = 200) =>
			new Response(JSON.stringify(body), {
				status,
				headers: { "Content-Type": "application/json" },
			});
		const invoice = (billingReason: string) => (url: URL) =>
			url.pathname === "/v1/invoice_payments"
				? json({ data: [{ invoice: "in_renewal" }] })
				: json({ id: "in_renewal", billing_reason: billingReason });

		it("finds the renewal through Stripe's invoice payments, records the dispute and alerts the admins", async () => {
			const { ctx, calls, sent, invoiceDisputes } = renewalShop(invoice("subscription_cycle"));
			const created = event("evt_c", "charge.dispute.created", "needs_response");
			const res = await deliverWebhook(ctx, created, {
				"stripe-signature": await stripeSignature(created),
			});
			expect(((await res.json()) as { dispute?: string }).dispute).toBe("opened");
			expect(calls[0]?.searchParams.get("payment[payment_intent]")).toBe("pi_dispute");
			expect(calls[0]?.searchParams.get("payment[type]")).toBe("payment_intent");
			expect(invoiceDisputes()?.[0]?.status).toBe("open");
			expect(sent.map((m) => m.subject)).toEqual(["Payment disputed on a subscription renewal"]);
		});

		it("reads the invoice off the PaymentIntent on API versions without invoice payments", async () => {
			const { ctx, invoiceDisputes } = renewalShop((url) =>
				url.pathname === "/v1/invoice_payments"
					? json({ error: { message: "Unrecognized request URL" } }, 404)
					: url.pathname === "/v1/payment_intents/pi_dispute"
						? json({ id: "pi_dispute", invoice: "in_renewal" })
						: json({ id: "in_renewal", billing_reason: "subscription_cycle" }),
			);
			const created = event("evt_c", "charge.dispute.created", "needs_response");
			await deliverWebhook(ctx, created, { "stripe-signature": await stripeSignature(created) });
			expect(invoiceDisputes()?.[0]?.status).toBe("open");
		});

		it("keeps a first payment's dispute when Stripe names no subscription", async () => {
			const { ctx, sent, invoiceDisputes } = renewalShop(invoice("subscription_create"));
			const created = event("evt_c", "charge.dispute.created", "needs_response");
			const res = await deliverWebhook(ctx, created, {
				"stripe-signature": await stripeSignature(created),
			});
			expect(((await res.json()) as { orphan?: boolean }).orphan).toBe(true);
			expect(invoiceDisputes()).toBeUndefined();
			expect(sent).toHaveLength(0);
		});

		it("keeps the dispute when Stripe can't be asked, and records it on a later event", async () => {
			let up = false;
			const { ctx, invoiceDisputes } = renewalShop((url) =>
				up ? invoice("subscription_cycle")(url) : json({ error: { message: "down" } }, 500),
			);
			const created = event("evt_c", "charge.dispute.created", "needs_response");
			await deliverWebhook(ctx, created, { "stripe-signature": await stripeSignature(created) });
			expect(invoiceDisputes()).toBeUndefined();
			up = true;
			const updated = event("evt_u", "charge.dispute.updated", "under_review");
			await deliverWebhook(ctx, updated, { "stripe-signature": await stripeSignature(updated) });
			expect(invoiceDisputes()?.[0]?.status).toBe("open");
		});

		describe("on a subscription's first payment", () => {
			/** Stripe's answer for the first invoice of `sub_first`, on either API shape. */
			const firstInvoice =
				(shape: "subscription" | "parent" = "parent") =>
				(url: URL) =>
					url.pathname === "/v1/invoice_payments"
						? json({ data: [{ invoice: "in_first" }] })
						: json({
								id: "in_first",
								billing_reason: "subscription_create",
								...(shape === "parent"
									? { parent: { subscription_details: { subscription: "sub_first" } } }
									: { subscription: "sub_first" }),
							});
			/** The checkout order of `sub_first`, stored under the subscription id. */
			function firstOrder(): Order {
				return {
					...stripeOrder(),
					id: "ord_first",
					stripePaymentIntentId: "sub_first",
					paymentReference: "pi_dispute",
					subscriptionIds: ["sub_local"],
				} as unknown as Order;
			}

			for (const shape of ["parent", "subscription"] as const) {
				it(`records the dispute on the checkout order (invoice ${shape})`, async () => {
					const { ctx, sent, invoiceDisputes, getCol } = renewalShop(firstInvoice(shape));
					getCol("orders").set("ord_first", firstOrder() as unknown as Record<string, unknown>);
					const created = event("evt_c", "charge.dispute.created", "needs_response");
					const res = await deliverWebhook(ctx, created, {
						"stripe-signature": await stripeSignature(created),
					});
					expect(((await res.json()) as { dispute?: string }).dispute).toBe("opened");
					expect(orderRow(getCol, "ord_first").disputes?.[0]?.status).toBe("open");
					expect(invoiceDisputes()).toBeUndefined();
					expect(sent).toHaveLength(1);
				});
			}

			it("counts a lost first payment against its checkout order", async () => {
				const { ctx, getCol } = renewalShop(firstInvoice());
				getCol("orders").set("ord_first", firstOrder() as unknown as Record<string, unknown>);
				const lost = event("evt_l", "charge.dispute.closed", "lost");
				await deliverWebhook(ctx, lost, { "stripe-signature": await stripeSignature(lost) });
				const after = orderRow(getCol, "ord_first");
				expect(after.disputes?.[0]?.status).toBe("lost");
				expect(after.refundedTotal.amount).toBe(2000);
			});

			it("applies a dispute that arrived before the order once the order exists", async () => {
				const { ctx, sent, getCol } = renewalShop(firstInvoice());
				const created = event("evt_c", "charge.dispute.created", "needs_response");
				const res = await deliverWebhook(ctx, created, {
					"stripe-signature": await stripeSignature(created),
				});
				expect(((await res.json()) as { orphan?: boolean }).orphan).toBe(true);
				expect(sent).toHaveLength(0);

				// The subscription checkout creates the order, then records the
				// PaymentIntent that paid its first invoice.
				const order = firstOrder();
				getCol("orders").set("ord_first", order as unknown as Record<string, unknown>);
				await applyPendingDisputes(ctx as unknown as PluginContext, order);
				expect(orderRow(getCol, "ord_first").disputes?.[0]?.status).toBe("open");
				expect(sent).toHaveLength(1);
				expect(await ctx.kv.get("dispute:pending:stripe:pi_dispute")).toBeNull();
			});
		});
	});
});
