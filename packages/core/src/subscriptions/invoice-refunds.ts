import type { PluginContext, StorageCollection } from "emdash";
import { money, type Money } from "../money";
import type { StripeRefund } from "../stripe/refunds";
import type { SubscriptionInvoice } from "../types";
import { randomId } from "../util/ids";
import { isUniqueViolation } from "../util/storage";

interface InvoiceRefundObservation {
	eventKey: string;
	eventCreated: number;
	invoiceId: string;
	providerRefundId: string;
	amount: Money;
	status: StripeRefund["status"];
}

function refundStores(ctx: PluginContext) {
	return ctx.storage as unknown as {
		subscription_invoices: StorageCollection<SubscriptionInvoice>;
		subscription_invoice_refunds: StorageCollection<InvoiceRefundObservation>;
	};
}

export async function recordStripeInvoiceRefund(
	ctx: PluginContext,
	refund: StripeRefund,
	eventKey: string,
	eventCreated: number,
): Promise<boolean> {
	if (!refund.payment_intent || !refund.id) return false;
	const { subscription_invoices, subscription_invoice_refunds } = refundStores(ctx);
	const { items } = await subscription_invoices.query({
		where: { stripePaymentIntentId: refund.payment_intent },
		limit: 2,
	});
	const row = items[0];
	if (!row || items.length !== 1 || row.data.status !== "paid") return false;
	const currency = refund.currency?.toUpperCase();
	if (
		currency !== row.data.amount.currency ||
		!Number.isSafeInteger(refund.amount) ||
		refund.amount <= 0 ||
		refund.amount > row.data.amount.amount
	)
		return false;

	// Observations are immutable. An older, concurrent callback cannot replace a settled refund.
	try {
		await subscription_invoice_refunds.put(randomId(), {
			eventKey,
			eventCreated,
			invoiceId: row.id,
			providerRefundId: refund.id,
			amount: money(currency, refund.amount),
			status: refund.status,
		});
	} catch (err) {
		if (!isUniqueViolation(err)) throw err;
	}
	return true;
}

export async function listSubscriptionInvoiceRefunds(ctx: PluginContext, invoiceId: string) {
	const { subscription_invoices, subscription_invoice_refunds } = refundStores(ctx);
	const invoice = await subscription_invoices.get(invoiceId);
	if (!invoice) return null;

	const latest = new Map<string, InvoiceRefundObservation>();
	let cursor: string | undefined;
	do {
		const page = await subscription_invoice_refunds.query({
			where: { invoiceId },
			limit: 100,
			cursor,
		});
		for (const { data } of page.items) {
			const current = latest.get(data.providerRefundId);
			if (
				!current ||
				data.eventCreated > current.eventCreated ||
				(data.eventCreated === current.eventCreated && data.status === "succeeded")
			) {
				latest.set(data.providerRefundId, data);
			}
		}
		cursor = page.hasMore ? (page.cursor ?? undefined) : undefined;
	} while (cursor);

	const refunds = [...latest.values()].map(({ providerRefundId, amount, status }) => ({
		providerRefundId,
		amount,
		status,
	}));
	const confirmed = refunds.reduce(
		(total, refund) => (refund.status === "succeeded" ? total + refund.amount.amount : total),
		0,
	);
	return { refunds, refundedTotal: money(invoice.amount.currency, confirmed) };
}
