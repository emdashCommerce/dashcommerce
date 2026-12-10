/**
 * Disputes (chargebacks), from a provider's normalised `dispute.updated`
 * event. Core records each dispute on its order, emails the store's admins
 * once when it first sees one (whatever its status), and counts a lost one
 * like a refund. A lost dispute that later turns won stops counting.
 * Evidence is answered in the provider's dashboard; core never submits it.
 *
 * A dispute can arrive before its order exists: Stripe sends
 * `charge.dispute.created` alongside `charge.succeeded`, seconds before
 * `checkout.session.completed` creates the order. Such a dispute is kept in
 * KV and applied, in arrival order, once the order is created (see
 * `applyPendingDisputes`). One whose payment never becomes an order expires.
 *
 * A dispute on a subscription renewal has no order (renewals are stored as
 * subscription invoices). It is recorded on that invoice and alerted, but not
 * counted against any order: the order holds only the first payment.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { type DisputedPayment, sendDisputeAlert } from "../emails/dispute";
import { money } from "../money";
import { type NormalizedPaymentEvent, getPaymentProvider } from "../payment-provider";
import type { Customer, Order, OrderDispute, Subscription, SubscriptionInvoice } from "../types";
import { findOrderByPaymentIntent, loadOrder } from "./create";
import { recordLostDispute, reverseLostDispute } from "./refund";

type OrdersStore = StorageCollection<Order>;
function ordersStore(ctx: PluginContext): OrdersStore {
	return (ctx.storage as unknown as { orders: OrdersStore }).orders;
}

type InvoiceStore = StorageCollection<SubscriptionInvoice>;
function invoiceStore(ctx: PluginContext): InvoiceStore {
	return (ctx.storage as unknown as { subscription_invoices: InvoiceStore }).subscription_invoices;
}

export type DisputeEvent = Extract<NormalizedPaymentEvent, { type: "dispute.updated" }>;

/**
 * Finds the stored invoice id of a renewal from the provider, for a provider
 * whose renewals aren't stored under the payment reference (Stripe stores
 * them under the `in_…` invoice id). Called only when no order matches.
 */
export type RenewalInvoiceResolver = (paymentReference: string) => Promise<string | undefined>;

export type DisputeUpdateOutcome =
	| "opened"
	| "updated"
	| "unchanged"
	| "unknown"
	| "other-provider";

/** Set when an alert email failed, so the webhook asks the provider to retry. */
interface AlertReport {
	alertFailed: boolean;
}

export async function applyDisputeUpdate(
	ctx: PluginContext,
	event: DisputeEvent,
	resolveRenewalInvoice?: RenewalInvoiceResolver,
): Promise<{ outcome: DisputeUpdateOutcome; alertFailed: boolean }> {
	const report: AlertReport = { alertFailed: false };
	const outcome = await applyDispute(ctx, event, report, resolveRenewalInvoice);
	if (outcome !== "unknown") {
		// Earlier disputes for this payment may still be kept from before
		// its order existed (if applying them then failed): finish the job.
		await applyPendingFor(ctx, event.providerId, event.paymentReference, resolveRenewalInvoice);
	}
	return { outcome, alertFailed: report.alertFailed };
}

async function applyDispute(
	ctx: PluginContext,
	event: DisputeEvent,
	report: AlertReport,
	resolveRenewalInvoice?: RenewalInvoiceResolver,
): Promise<DisputeUpdateOutcome> {
	const order = await findOrderByPaymentIntent(ctx, event.paymentReference);
	if (!order) {
		const invoice = await findRenewalInvoice(ctx, event, resolveRenewalInvoice);
		if (invoice) return applyRenewalDispute(ctx, event, invoice, report);
		return holdUntilOrderExists(ctx, event);
	}
	if ((order.providerId ?? "stripe") !== event.providerId) {
		ctx.log.warn("Dispute from a provider that did not take the payment", {
			providerId: event.providerId,
			providerDisputeId: event.providerDisputeId,
			orderId: order.id,
		});
		return "other-provider";
	}

	const disputes = order.disputes ?? [];
	const previous = findDispute(disputes, event);
	// A settled dispute never moves again (late or out-of-order deliveries),
	// except a loss the provider later reverses in the store's favour.
	if (previous && previous.status !== "open") {
		// A redelivered loss still makes sure it was counted: if the earlier
		// delivery stored the dispute but failed before counting it, the retry
		// finishes the job. Counting is keyed on the dispute, so this is safe.
		if (previous.status === "lost" && event.status === "lost") {
			await recordLostDispute(ctx, order, previous);
		}
		if (previous.status === "lost" && event.status === "won") {
			return applyLostThenWon(ctx, order, previous);
		}
		if (previous.alertPending) {
			await sendOrderAlert(
				ctx,
				order,
				previous,
				previous.providerLabel ?? event.providerId,
				report,
			);
		}
		return "unchanged";
	}

	const dispute = nextDispute(event, previous);
	// Stored as pending until the alert is sent, so a crash or a failed send
	// is retried on the provider's next delivery.
	const alertDue = !previous || previous.alertPending === true;
	const stored: OrderDispute = alertDue ? { ...dispute, alertPending: true } : dispute;
	const updated: Order = {
		...order,
		disputes: replaceDispute(disputes, previous, stored),
		updatedAt: dispute.updatedAt,
	};
	await ordersStore(ctx).put(order.id, updated);

	if (dispute.status === "lost") {
		await recordLostDispute(ctx, updated, dispute);
		ctx.log.warn("Dispute lost; counted as a refund", {
			orderId: order.id,
			providerDisputeId: dispute.providerDisputeId,
		});
		if (hasVendorShares(updated)) {
			// Vendors were paid their shares when the payment was split; the
			// provider took the whole disputed amount back from the store.
			ctx.log.warn("Dispute lost on a split payment; vendor shares were not taken back", {
				orderId: order.id,
				providerDisputeId: dispute.providerDisputeId,
			});
		}
	}

	if (alertDue) {
		await sendOrderAlert(ctx, updated, stored, dispute.providerLabel ?? event.providerId, report);
	}
	return previous ? "updated" : "opened";
}

/**
 * Send the admins' alert for a dispute stored as pending, then clear the flag
 * on the order as it now stands. A failed send leaves it pending and reports
 * it, so the webhook asks the provider to deliver the event again.
 */
async function sendOrderAlert(
	ctx: PluginContext,
	order: Order,
	dispute: OrderDispute,
	providerLabel: string,
	report: AlertReport,
): Promise<void> {
	const result = await sendDisputeAlert(ctx, order, dispute, providerLabel);
	if (result === "failed") {
		report.alertFailed = true;
		return;
	}
	const fresh = (await loadOrder(ctx, order.id)) ?? order;
	const disputes = fresh.disputes ?? [];
	const current = findDispute(disputes, dispute);
	if (!current?.alertPending) return;
	const { alertPending: _sent, ...cleared } = current;
	await ordersStore(ctx).put(fresh.id, {
		...fresh,
		disputes: replaceDispute(disputes, current, cleared),
	});
}

/** True when part of the order's payment went to vendors (Stripe Connect or provider splits). */
export function hasVendorShares(order: Order): boolean {
	return (
		(order.vendorSplits?.length ?? 0) > 0 || (order.providerSplits?.allocations.length ?? 0) > 0
	);
}

/**
 * A lost dispute turned won: stop counting it as a refund, then record the
 * new status. In that order, so a failure in between leaves the dispute
 * lost and the provider's retry finishes the reversal; `reverseLostDispute`
 * marks the order in the same write as its totals, so the retry doesn't
 * subtract twice.
 */
async function applyLostThenWon(
	ctx: PluginContext,
	order: Order,
	previous: OrderDispute,
): Promise<DisputeUpdateOutcome> {
	await reverseLostDispute(ctx, order, previous);
	const fresh = (await loadOrder(ctx, order.id)) ?? order;
	const now = new Date().toISOString();
	const won: OrderDispute = { ...previous, status: "won", updatedAt: now };
	const disputes = fresh.disputes ?? [];
	await ordersStore(ctx).put(order.id, {
		...fresh,
		disputes: replaceDispute(disputes, findDispute(disputes, previous), won),
		updatedAt: now,
	});
	ctx.log.warn("Lost dispute turned won; no longer counted as a refund", {
		orderId: order.id,
		providerDisputeId: previous.providerDisputeId,
	});
	return "updated";
}

async function findRenewalInvoice(
	ctx: PluginContext,
	event: DisputeEvent,
	resolveRenewalInvoice?: RenewalInvoiceResolver,
): Promise<SubscriptionInvoice | null> {
	// Provider-managed renewals are stored under `${providerId}:${reference}`.
	const managed = await invoiceByKey(ctx, `${event.providerId}:${event.paymentReference}`);
	if (managed || !resolveRenewalInvoice) return managed;
	let invoiceId: string | undefined;
	try {
		invoiceId = await resolveRenewalInvoice(event.paymentReference);
	} catch (err) {
		// Keep the dispute; a later event for it tries again.
		ctx.log.warn("Could not ask the provider which renewal a disputed payment paid", {
			providerId: event.providerId,
			paymentReference: event.paymentReference,
			error: err instanceof Error ? err.message : String(err),
		});
		return null;
	}
	return invoiceId ? invoiceByKey(ctx, invoiceId) : null;
}

async function invoiceByKey(ctx: PluginContext, key: string): Promise<SubscriptionInvoice | null> {
	const result = await invoiceStore(ctx).query({ where: { stripeInvoiceId: key }, limit: 1 });
	const row = result.items[0];
	return row ? { ...(row.data as SubscriptionInvoice), id: row.id } : null;
}

/**
 * A dispute on a subscription renewal: recorded on the renewal's invoice and
 * alerted with the customer's email, never counted against an order.
 */
async function applyRenewalDispute(
	ctx: PluginContext,
	event: DisputeEvent,
	invoice: SubscriptionInvoice,
	report: AlertReport,
): Promise<DisputeUpdateOutcome> {
	const disputes = invoice.disputes ?? [];
	const previous = findDispute(disputes, event);
	// Nothing was counted for a renewal, so a lost one may still turn won.
	const lostThenWon = previous?.status === "lost" && event.status === "won";
	if (previous && previous.status !== "open" && !lostThenWon) {
		if (previous.alertPending) await sendRenewalAlert(ctx, event, invoice, previous, report);
		return "unchanged";
	}

	const dispute = nextDispute(event, previous);
	const alertDue = !previous || previous.alertPending === true;
	const stored: OrderDispute = alertDue ? { ...dispute, alertPending: true } : dispute;
	const updatedInvoice: SubscriptionInvoice = {
		...invoice,
		disputes: replaceDispute(disputes, previous, stored),
	};
	await invoiceStore(ctx).put(invoice.id, updatedInvoice);
	const logFields = {
		subscriptionId: invoice.subscriptionId,
		invoiceId: invoice.id,
		providerDisputeId: dispute.providerDisputeId,
	};
	if (dispute.status === "lost") {
		ctx.log.warn(
			"Dispute lost on a subscription renewal; not counted against any order",
			logFields,
		);
	}
	if (!previous) ctx.log.warn("Dispute on a subscription renewal", logFields);
	if (alertDue) await sendRenewalAlert(ctx, event, updatedInvoice, stored, report);
	return previous ? "updated" : "opened";
}

/** As {@link sendOrderAlert}, for a dispute recorded on a renewal invoice. */
async function sendRenewalAlert(
	ctx: PluginContext,
	event: DisputeEvent,
	invoice: SubscriptionInvoice,
	dispute: OrderDispute,
	report: AlertReport,
): Promise<void> {
	const customerEmail = await renewalCustomerEmail(ctx, invoice.subscriptionId);
	const payment: DisputedPayment = {
		kind: "renewal",
		paymentReference: event.paymentReference,
		subscriptionId: invoice.subscriptionId,
		...(customerEmail ? { customerEmail } : {}),
	};
	const result = await sendDisputeAlert(
		ctx,
		payment,
		dispute,
		dispute.providerLabel ?? event.providerId,
	);
	if (result === "failed") {
		report.alertFailed = true;
		return;
	}
	const disputes = invoice.disputes ?? [];
	const current = findDispute(disputes, dispute);
	if (!current?.alertPending) return;
	const { alertPending: _sent, ...cleared } = current;
	await invoiceStore(ctx).put(invoice.id, {
		...invoice,
		disputes: replaceDispute(disputes, current, cleared),
	});
}

async function renewalCustomerEmail(
	ctx: PluginContext,
	subscriptionId: string,
): Promise<string | undefined> {
	const storage = ctx.storage as unknown as {
		subscriptions: StorageCollection<Subscription>;
		customers: StorageCollection<Customer>;
	};
	const sub = await storage.subscriptions.get(subscriptionId);
	if (!sub) return undefined;
	const customer = await storage.customers.get(sub.customerId);
	return customer?.email || undefined;
}

function findDispute(
	disputes: OrderDispute[],
	key: { providerId: string; providerDisputeId: string },
): OrderDispute | undefined {
	return disputes.find(
		(d) => d.providerId === key.providerId && d.providerDisputeId === key.providerDisputeId,
	);
}

function replaceDispute(
	disputes: OrderDispute[],
	previous: OrderDispute | undefined,
	next: OrderDispute,
): OrderDispute[] {
	return previous ? disputes.map((d) => (d === previous ? next : d)) : [...disputes, next];
}

function nextDispute(event: DisputeEvent, previous: OrderDispute | undefined): OrderDispute {
	const now = new Date().toISOString();
	const dueAt = event.dueAt ?? previous?.dueAt;
	const reason = event.reason ?? previous?.reason;
	const providerLabel = getPaymentProvider(event.providerId)?.label ?? previous?.providerLabel;
	return {
		providerId: event.providerId,
		providerDisputeId: event.providerDisputeId,
		status: event.status,
		amount: money(event.currency.toUpperCase(), event.amount),
		...(providerLabel ? { providerLabel } : {}),
		...(reason ? { reason } : {}),
		...(dueAt ? { dueAt } : {}),
		openedAt: previous?.openedAt ?? now,
		updatedAt: now,
	};
}

/** Disputes that arrived before their order, keyed by provider and payment. */
const PENDING_PREFIX = "dispute:pending:";
/** Long enough for any checkout to finish; then the payment isn't ours. */
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface PendingDisputes {
	events: DisputeEvent[];
	createdAt: string;
	expiresAt: string;
}

function pendingKey(providerId: string, paymentReference: string): string {
	return `${PENDING_PREFIX}${providerId}:${paymentReference}`;
}

/**
 * Keep a dispute whose payment has no order yet, so it can be applied when
 * the order is created. The webhook still answers 200: the payment may be
 * another app's on a shared provider account, which must not be retried.
 */
async function holdUntilOrderExists(
	ctx: PluginContext,
	event: DisputeEvent,
): Promise<DisputeUpdateOutcome> {
	const key = pendingKey(event.providerId, event.paymentReference);
	const now = Date.now();
	const held = await ctx.kv.get<PendingDisputes>(key);
	const live = held && Date.parse(held.expiresAt) > now ? held : null;
	const events = live?.events ?? [];
	if (!events.some((e) => e.providerEventId === event.providerEventId)) {
		// The provider's raw payload isn't needed to apply the dispute.
		events.push({ ...event, raw: null });
	}
	await ctx.kv.set(key, {
		events,
		createdAt: live?.createdAt ?? new Date(now).toISOString(),
		expiresAt: new Date(now + PENDING_TTL_MS).toISOString(),
	} satisfies PendingDisputes);
	ctx.log.warn("Dispute for a payment with no order yet; kept until its order is created", {
		providerId: event.providerId,
		providerDisputeId: event.providerDisputeId,
		paymentReference: event.paymentReference,
	});

	// The order may have been created while this was being kept, after its
	// creation looked for pending disputes. Look once more so none is missed.
	const late = await findOrderByPaymentIntent(ctx, event.paymentReference);
	if (late) await applyPendingDisputes(ctx, late);
	return "unknown";
}

/**
 * Apply the disputes that arrived before this order, exactly as if each had
 * arrived after it (record, alert, count a loss), then forget them. Never
 * throws: a failure is logged and the disputes are kept for a later attempt
 * (the next dispute event for the payment, or a repeat of its order event).
 * Re-applying is safe, as disputes are matched by their provider id.
 */
export async function applyPendingDisputes(ctx: PluginContext, order: Order): Promise<void> {
	const reference = order.paymentReference ?? order.stripePaymentIntentId;
	if (!reference) return;
	await applyPendingFor(ctx, order.providerId ?? "stripe", reference);
}

async function applyPendingFor(
	ctx: PluginContext,
	providerId: string,
	paymentReference: string,
	resolveRenewalInvoice?: RenewalInvoiceResolver,
): Promise<void> {
	const key = pendingKey(providerId, paymentReference);
	try {
		const held = await ctx.kv.get<PendingDisputes>(key);
		if (!held) return;
		if (Date.parse(held.expiresAt) > Date.now()) {
			// A failed alert stays pending on the dispute; the next event sends it.
			const report: AlertReport = { alertFailed: false };
			for (const event of held.events) {
				await applyDispute(ctx, event, report, resolveRenewalInvoice);
			}
		}
		await ctx.kv.delete(key);
	} catch (err) {
		ctx.log.error("Could not apply a dispute that arrived before its order", {
			providerId,
			paymentReference,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

/** Forget kept disputes whose payment never became an order. */
export async function sweepExpiredPendingDisputes(ctx: PluginContext): Promise<number> {
	const now = Date.now();
	let swept = 0;
	for (const row of await ctx.kv.list(PENDING_PREFIX)) {
		const held = row.value as PendingDisputes | null;
		if (held && Date.parse(held.expiresAt) > now) continue;
		await ctx.kv.delete(row.key);
		swept += 1;
	}
	return swept;
}
