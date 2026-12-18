/**
 * Subscription storage helpers — idempotent upsert from Stripe events.
 *
 * Upsert keyed on `stripeSubscriptionId` (unique-indexed). Invoice upserts
 * key on `stripeInvoiceId` (unique-indexed).
 *
 * The public self-service route + dunning logic read these rows; they are
 * NEVER the source of truth for payment state — Stripe is. We mirror so
 * admin UI and notifications don't require a round-trip per render.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { randomId } from "../util/ids";
import { sendSubscriptionStartedOnce, startsWithThisWrite } from "../emails/subscription-started";
import type {
	Customer,
	IsoDateTime,
	Order,
	Subscription,
	SubscriptionInvoice,
	SubscriptionStatus,
} from "../types";
import { money } from "../money";
import {
	type StripeInvoice,
	type StripeSubscription,
	invoiceSubscriptionId,
	invoiceSubscriptionPeriod,
} from "../stripe/subscriptions";

type SubsStore = StorageCollection<Subscription>;
type SubsInvoiceStore = StorageCollection<SubscriptionInvoice>;
type CustomersStore = StorageCollection<Customer>;

export function subsStore(ctx: PluginContext): SubsStore {
	return (ctx.storage as unknown as { subscriptions: SubsStore }).subscriptions;
}
function invoiceStore(ctx: PluginContext): SubsInvoiceStore {
	return (ctx.storage as unknown as { subscription_invoices: SubsInvoiceStore })
		.subscription_invoices;
}
function customersStore(ctx: PluginContext): CustomersStore {
	return (ctx.storage as unknown as { customers: CustomersStore }).customers;
}

function secsToIso(s?: number | null): IsoDateTime | undefined {
	if (!s) return undefined;
	return new Date(s * 1000).toISOString();
}

/**
 * The billing period, from the subscription item on current Stripe API
 * versions or the subscription itself on older ones. With several items
 * the period that ends first is the one the customer has paid up to.
 */
function billingPeriod(sub: StripeSubscription): { start?: number; end?: number } {
	let period: { start?: number; end?: number } | undefined;
	for (const item of sub.items?.data ?? []) {
		if (!item.current_period_end) continue;
		if (period?.end === undefined || item.current_period_end < period.end) {
			period = { start: item.current_period_start, end: item.current_period_end };
		}
	}
	return {
		start: period?.start ?? sub.current_period_start,
		end: period?.end ?? sub.current_period_end,
	};
}

export async function findSubscription(
	ctx: PluginContext,
	stripeSubscriptionId: string,
): Promise<Subscription | null> {
	const result = await subsStore(ctx).query({
		where: { stripeSubscriptionId },
		limit: 1,
	});
	const row = result.items[0];
	if (!row) return null;
	return { ...(row.data as Subscription), id: row.id };
}

async function resolveCustomerId(
	ctx: PluginContext,
	stripeCustomerId: string,
): Promise<string | null> {
	// Match via stripeCustomerId stored on the customer row. Customers with
	// prior orders will already have this. For subscription-first sign-ups
	// we'd need an additional lookup, but at v1.0 every subscription comes
	// from an order path that already upserted the customer.
	const res = await customersStore(ctx).query({
		where: { stripeCustomerId },
		limit: 1,
	});
	const row = res.items[0];
	return row ? row.id : null;
}

/**
 * Stripe keeps a subscription "active" while its collection is paused, so
 * a set `pause_collection` is what tells us it is paused.
 */
function localStatus(sub: StripeSubscription): SubscriptionStatus {
	if (sub.pause_collection && (sub.status === "active" || sub.status === "trialing")) {
		return "paused";
	}
	return sub.status as SubscriptionStatus;
}

export async function upsertFromStripe(
	ctx: PluginContext,
	sub: StripeSubscription,
): Promise<Subscription> {
	const existing = await findSubscription(ctx, sub.id);

	const item = sub.items?.data?.[0];
	if (!item) throw new Error(`Stripe subscription ${sub.id} has no items`);
	const price = item.price;
	const now = new Date().toISOString();
	const currency = price.currency.toUpperCase();
	const period = billingPeriod(sub);

	// `||`, not `??`: a subscription event that beat `checkout.session.completed`
	// stored "" for an unknown customer, and a later event must fill it in.
	const customerId =
		existing?.customerId || (await resolveCustomerId(ctx, sub.customer)) || "";
	if (!customerId) {
		ctx.log.warn("Subscription upsert: no customer row for Stripe customer id", {
			stripeCustomerId: sub.customer,
			stripeSubscriptionId: sub.id,
		});
	}

	const productId =
		existing?.productId ?? sub.metadata?.dashcommerceProductId ?? "";
	const variantId = existing?.variantId ?? sub.metadata?.dashcommerceVariantId;

	const record: Subscription = {
		id: existing?.id ?? randomId(),
		stripeSubscriptionId: sub.id,
		customerId,
		productId,
		...(variantId ? { variantId } : {}),
		status: localStatus(sub),
		currency,
		unitAmount: money(currency, price.unit_amount),
		quantity: item.quantity,
		// Every item recurs: the product, and the tax and shipping lines
		// checkout adds, so their sum is what each period charges.
		renewalAmount: money(
			currency,
			sub.items.data.reduce((sum, i) => sum + i.price.unit_amount * i.quantity, 0),
		),
		interval:
			(price.recurring?.interval as Subscription["interval"]) ??
			existing?.interval ??
			"month",
		intervalCount:
			price.recurring?.interval_count ?? existing?.intervalCount ?? 1,
		...(secsToIso(sub.trial_end)
			? { trialEndsAt: secsToIso(sub.trial_end) as IsoDateTime }
			: {}),
		currentPeriodStart: secsToIso(period.start) ?? existing?.currentPeriodStart ?? now,
		currentPeriodEnd: secsToIso(period.end) ?? existing?.currentPeriodEnd ?? now,
		cancelAtPeriodEnd: sub.cancel_at_period_end,
		...(secsToIso(sub.canceled_at)
			? { canceledAt: secsToIso(sub.canceled_at) as IsoDateTime }
			: {}),
		createdAt: existing?.createdAt ?? now,
		updatedAt: now,
	};

	await subsStore(ctx).put(record.id, record);
	// A subscription event can beat checkout and arrive with no customer, or
	// arrive incomplete: the started email goes with whichever write first
	// knows who it is and finds it live.
	if (startsWithThisWrite(existing, record)) {
		await sendSubscriptionStartedOnce(ctx, record);
	}
	return record;
}

export async function upsertInvoiceFromStripe(
	ctx: PluginContext,
	inv: StripeInvoice,
): Promise<SubscriptionInvoice | null> {
	const stripeSubscriptionId = invoiceSubscriptionId(inv);
	if (!stripeSubscriptionId) return null;
	const sub = await findSubscription(ctx, stripeSubscriptionId);
	if (!sub) {
		ctx.log.warn("Invoice for unknown subscription", {
			invoiceId: inv.id,
			subscriptionId: stripeSubscriptionId,
		});
		return null;
	}

	// dedup on stripeInvoiceId unique index
	const existingRes = await invoiceStore(ctx).query({
		where: { stripeInvoiceId: inv.id },
		limit: 1,
	});
	const existing = existingRes.items[0];
	const id = existing?.id ?? randomId();

	const record: SubscriptionInvoice = {
		id,
		stripeInvoiceId: inv.id,
		...(inv.status === "paid" && inv.billing_reason === "subscription_cycle" && inv.payment_intent
			? { stripePaymentIntentId: inv.payment_intent }
			: { stripePaymentIntentId: existing?.data.stripePaymentIntentId }),
		subscriptionId: sub.id,
		amount: money(inv.currency.toUpperCase(), inv.amount_paid || inv.amount_due),
		status: inv.status,
		...(inv.status === "paid" ? { paidAt: new Date().toISOString() } : {}),
		attemptCount: inv.attempt_count ?? 0,
		createdAt:
			(existing?.data as SubscriptionInvoice | undefined)?.createdAt ??
			new Date().toISOString(),
	};
	await invoiceStore(ctx).put(id, record);

	const period = invoiceSubscriptionPeriod(inv);
	if (inv.status === "paid" && period) {
		await subsStore(ctx).put(sub.id, {
			...sub,
			currentPeriodStart: new Date(period.start * 1000).toISOString(),
			currentPeriodEnd: new Date(period.end * 1000).toISOString(),
			status: "active",
			updatedAt: new Date().toISOString(),
		});
	}

	return record;
}

/**
 * Link a Stripe subscription's first-period order and the local
 * subscription row, whichever webhook arrived first. Fills a blank
 * subscription customer from the order.
 */
export async function linkFirstPeriodOrder(
	ctx: PluginContext,
	order: Order,
	sub: Subscription,
): Promise<void> {
	if (!sub.customerId && order.customerId) {
		const withCustomer = {
			...sub,
			customerId: order.customerId,
			updatedAt: new Date().toISOString(),
		};
		await subsStore(ctx).put(sub.id, withCustomer);
		if (startsWithThisWrite(sub, withCustomer)) {
			await sendSubscriptionStartedOnce(ctx, withCustomer);
		}
	}
	if (order.subscriptionIds?.includes(sub.id)) return;
	const orders = (ctx.storage as unknown as { orders: StorageCollection<Order> }).orders;
	await orders.put(order.id, {
		...order,
		subscriptionIds: [...(order.subscriptionIds ?? []), sub.id],
		updatedAt: new Date().toISOString(),
	});
}
