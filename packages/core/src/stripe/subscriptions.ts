/**
 * Stripe Subscriptions + Invoices + Prices API.
 *
 * We read webhooks far more than we write — most lifecycle state changes
 * arrive via `customer.subscription.*` events and land in our
 * `subscriptions` storage. We only write to Stripe when:
 *
 *   - Customer self-service cancels / pauses / resumes a sub
 *   - Merchant changes plan (retriggers proration)
 *   - We need to create a Price on the fly at first-checkout (absent a
 *     pre-provisioned `subscriptionConfig.stripePriceId`)
 */

import type { PluginContext } from "emdash";
import { call, StripeApiError, type StripeClientOptions } from "./client";

export interface StripeSubscription {
	id: string;
	customer: string;
	status:
		| "active"
		| "trialing"
		| "past_due"
		| "canceled"
		| "unpaid"
		| "incomplete"
		| "incomplete_expired"
		| "paused";
	/**
	 * Unix seconds. API versions from 2025-03-31 moved the billing period
	 * onto each subscription item; older versions send it here.
	 */
	current_period_start?: number;
	current_period_end?: number;
	trial_end?: number | null;
	cancel_at_period_end: boolean;
	canceled_at?: number | null;
	metadata?: Record<string, string>;
	pause_collection?: {
		behavior: "keep_as_draft" | "mark_uncollectible" | "void";
		resumes_at?: number;
	} | null;
	items: {
		data: Array<{
			id: string;
			quantity: number;
			/** Unix seconds, on API versions from 2025-03-31. */
			current_period_start?: number;
			current_period_end?: number;
			price: {
				id: string;
				currency: string;
				unit_amount: number;
				recurring?: { interval: string; interval_count: number };
			};
		}>;
	};
	latest_invoice?: string;
}

export interface StripeInvoice {
	id: string;
	payment_intent?: string | null;
	subscription?: string;
	customer?: string;
	status: "draft" | "open" | "paid" | "uncollectible" | "void";
	amount_paid: number;
	amount_due: number;
	currency: string;
	attempt_count: number;
	attempted: boolean;
	/**
	 * Why Stripe issued this invoice. "subscription_create" and
	 * "subscription" fire for the initial period which is already
	 * covered by the regular order receipt, so we want to skip renewal
	 * emails on those. Renewal is "subscription_cycle";
	 * "subscription_update" covers plan changes mid-period.
	 */
	billing_reason?:
		| "manual"
		| "upcoming"
		| "subscription_create"
		| "subscription_cycle"
		| "subscription_update"
		| "subscription_threshold"
		| "subscription"
		| "quote_accept"
		| "automatic_pending_invoice_item_invoice"
		| string;
	next_payment_attempt?: number | null;
	period_start?: number;
	period_end?: number;
	paid?: boolean;
	hosted_invoice_url?: string | null;
	/** From API version 2025-03-31, a subscription invoice names its subscription here. */
	parent?: {
		type?: string;
		subscription_details?: { subscription?: string | null } | null;
	} | null;
	/** The invoice's lines; a subscription line carries the period it bills. */
	lines?: {
		data?: Array<{
			period?: { start?: number; end?: number };
			parent?: {
				type?: string;
				subscription_item_details?: { subscription?: string | null } | null;
			} | null;
		}>;
	};
}

/**
 * The PaymentIntent that paid an invoice, so an order paid through it can be
 * refunded. From API version 2025-03-31 an invoice's payments are listed by
 * `/v1/invoice_payments`; older versions put `payment_intent` on the invoice.
 * Returns undefined when the invoice has no payment (a free trial).
 */
export async function invoicePaymentIntentId(
	ctx: PluginContext,
	invoiceId: string,
	client: StripeClientOptions,
): Promise<string | undefined> {
	try {
		const list = await call<{
			data?: Array<{
				status?: string;
				payment?: { type?: string; payment_intent?: string | null };
			}>;
		}>(ctx, {
			method: "GET",
			path: "/invoice_payments",
			params: { invoice: invoiceId, limit: 10 },
			client,
		});
		const payments = (list.data ?? []).filter((p) => p.payment?.payment_intent);
		const paid = payments.find((p) => p.status === "paid") ?? payments[0];
		if (paid?.payment?.payment_intent) return paid.payment.payment_intent;
	} catch (error) {
		if (!(error instanceof StripeApiError)) throw error;
		if (error.status === 429 || error.status >= 500) throw error;
		if (error.status !== 400 && error.status !== 404) return undefined;
		// Older API versions have no invoice payments list; read the invoice.
	}
	try {
		const invoice = await call<{ payment_intent?: string | null }>(ctx, {
			method: "GET",
			path: `/invoices/${encodeURIComponent(invoiceId)}`,
			client,
		});
		return invoice.payment_intent ?? undefined;
	} catch (error) {
		if (error instanceof StripeApiError && error.status !== 429 && error.status < 500) {
			return undefined;
		}
		throw error;
	}
}

/** The subscription invoice a PaymentIntent paid: a renewal, or a first payment. */
export type SubscriptionPayment =
	| { kind: "renewal"; invoiceId: string }
	| { kind: "first-payment"; subscriptionId: string };

/**
 * The subscription invoice a PaymentIntent paid, so a dispute on it can be
 * found. From API version 2025-03-31 that is `/v1/invoice_payments` filtered
 * by the PaymentIntent; older versions put `invoice` on the PaymentIntent.
 * A subscription's first invoice is reported with its subscription, which
 * its checkout order is stored under. Undefined for a payment with no invoice.
 */
export async function subscriptionPaymentForIntent(
	ctx: PluginContext,
	paymentIntentId: string,
	client: StripeClientOptions,
): Promise<SubscriptionPayment | undefined> {
	let invoiceId: string | undefined;
	try {
		const list = await call<{ data?: Array<{ invoice?: string | null }> }>(ctx, {
			method: "GET",
			path: "/invoice_payments",
			params: {
				payment: { type: "payment_intent", payment_intent: paymentIntentId },
				status: "paid",
				limit: 10,
			},
			client,
		});
		invoiceId = (list.data ?? []).find((p) => p.invoice)?.invoice ?? undefined;
	} catch {
		// Older API versions have no invoice payments list; read the PaymentIntent.
		const intent = await call<{ invoice?: string | { id?: string } | null }>(ctx, {
			method: "GET",
			path: `/payment_intents/${encodeURIComponent(paymentIntentId)}`,
			client,
		});
		invoiceId = typeof intent.invoice === "string" ? intent.invoice : intent.invoice?.id;
	}
	if (!invoiceId) return undefined;
	const invoice = await call<Pick<StripeInvoice, "billing_reason" | "subscription" | "parent">>(
		ctx,
		{
			method: "GET",
			path: `/invoices/${encodeURIComponent(invoiceId)}`,
			client,
		},
	);
	if (invoice.billing_reason !== "subscription_create") return { kind: "renewal", invoiceId };
	const subscriptionId = invoiceSubscriptionId(invoice);
	return subscriptionId ? { kind: "first-payment", subscriptionId } : undefined;
}

export interface StripePrice {
	id: string;
	currency: string;
	unit_amount: number;
	recurring?: { interval: "day" | "week" | "month" | "year"; interval_count: number };
	product: string;
}

export interface CreateSubscriptionInput {
	customer: string;
	items: Array<{ price: string; quantity?: number }>;
	trialPeriodDays?: number;
	metadata?: Record<string, string>;
	defaultPaymentMethod?: string;
	expand?: string[];
}

export async function createSubscription(
	ctx: PluginContext,
	input: CreateSubscriptionInput,
	client: StripeClientOptions,
	idempotencyKey: string,
): Promise<StripeSubscription> {
	const params: Record<string, unknown> = {
		customer: input.customer,
		items: input.items.map((it) => ({ price: it.price, quantity: it.quantity ?? 1 })),
	};
	if (input.trialPeriodDays !== undefined) params.trial_period_days = input.trialPeriodDays;
	if (input.metadata) params.metadata = input.metadata;
	if (input.defaultPaymentMethod) params.default_payment_method = input.defaultPaymentMethod;
	if (input.expand) params.expand = input.expand;
	return call<StripeSubscription>(ctx, {
		method: "POST",
		path: "/subscriptions",
		params: params as Record<string, never>,
		idempotencyKey,
		client,
	});
}

export async function retrieveSubscription(
	ctx: PluginContext,
	id: string,
	client: StripeClientOptions,
): Promise<StripeSubscription> {
	return call<StripeSubscription>(ctx, {
		method: "GET",
		path: `/subscriptions/${encodeURIComponent(id)}`,
		client,
	});
}

export interface UpdateSubscriptionInput {
	cancelAtPeriodEnd?: boolean;
	pauseCollection?: {
		behavior: "keep_as_draft" | "mark_uncollectible" | "void";
		resumesAt?: number;
	} | null;
	items?: Array<{ id?: string; price?: string; quantity?: number; deleted?: boolean }>;
	prorationBehavior?: "create_prorations" | "none" | "always_invoice";
	metadata?: Record<string, string>;
}

export async function updateSubscription(
	ctx: PluginContext,
	id: string,
	input: UpdateSubscriptionInput,
	client: StripeClientOptions,
	idempotencyKey: string,
): Promise<StripeSubscription> {
	const params: Record<string, unknown> = {};
	if (input.cancelAtPeriodEnd !== undefined) {
		params.cancel_at_period_end = input.cancelAtPeriodEnd;
	}
	if (input.pauseCollection === null) {
		params.pause_collection = "";
	} else if (input.pauseCollection) {
		params.pause_collection = {
			behavior: input.pauseCollection.behavior,
			...(input.pauseCollection.resumesAt !== undefined
				? { resumes_at: input.pauseCollection.resumesAt }
				: {}),
		};
	}
	if (input.items) params.items = input.items;
	if (input.prorationBehavior) params.proration_behavior = input.prorationBehavior;
	if (input.metadata) params.metadata = input.metadata;
	return call<StripeSubscription>(ctx, {
		method: "POST",
		path: `/subscriptions/${encodeURIComponent(id)}`,
		params: params as Record<string, never>,
		idempotencyKey,
		client,
	});
}

/** Cancel immediately. */
export async function cancelSubscription(
	ctx: PluginContext,
	id: string,
	client: StripeClientOptions,
	idempotencyKey: string,
): Promise<StripeSubscription> {
	return call<StripeSubscription>(ctx, {
		method: "DELETE",
		path: `/subscriptions/${encodeURIComponent(id)}`,
		idempotencyKey,
		client,
	});
}

export interface CreatePriceInput {
	currency: string;
	unitAmount: number;
	recurring: { interval: "day" | "week" | "month" | "year"; intervalCount: number };
	product: string; // Stripe product id
}

export async function createPrice(
	ctx: PluginContext,
	input: CreatePriceInput,
	client: StripeClientOptions,
	idempotencyKey: string,
): Promise<StripePrice> {
	const params: Record<string, unknown> = {
		currency: input.currency.toLowerCase(),
		unit_amount: input.unitAmount,
		product: input.product,
		recurring: {
			interval: input.recurring.interval,
			interval_count: input.recurring.intervalCount,
		},
	};
	return call<StripePrice>(ctx, {
		method: "POST",
		path: "/prices",
		params: params as Record<string, never>,
		idempotencyKey,
		client,
	});
}

export interface CreateProductInput {
	name: string;
	metadata?: Record<string, string>;
}

export interface StripeProduct {
	id: string;
	name: string;
}

export async function createProduct(
	ctx: PluginContext,
	input: CreateProductInput,
	client: StripeClientOptions,
	idempotencyKey: string,
): Promise<StripeProduct> {
	const params: Record<string, unknown> = {
		name: input.name,
		...(input.metadata ? { metadata: input.metadata } : {}),
	};
	return call<StripeProduct>(ctx, {
		method: "POST",
		path: "/products",
		params: params as Record<string, never>,
		idempotencyKey,
		client,
	});
}

/** The subscription an invoice belongs to, on any Stripe API version. */
export function invoiceSubscriptionId(
	inv: Pick<StripeInvoice, "subscription" | "parent">,
): string | undefined {
	return inv.subscription ?? inv.parent?.subscription_details?.subscription ?? undefined;
}

/**
 * The subscription period an invoice bills, from its subscription lines. The
 * invoice's own `period_start`/`period_end` aren't that: on the first invoice
 * they're both the creation time. Older payloads without line periods fall
 * back to them.
 */
export function invoiceSubscriptionPeriod(
	inv: StripeInvoice,
): { start: number; end: number } | undefined {
	const periods = (inv.lines?.data ?? [])
		.map((line) => line.period)
		.filter(
			(p): p is { start: number; end: number } =>
				typeof p?.start === "number" && typeof p?.end === "number" && p.end > p.start,
		);
	if (periods.length > 0) {
		return {
			start: Math.min(...periods.map((p) => p.start)),
			end: Math.max(...periods.map((p) => p.end)),
		};
	}
	if (inv.period_start && inv.period_end && inv.period_end > inv.period_start) {
		return { start: inv.period_start, end: inv.period_end };
	}
	return undefined;
}
