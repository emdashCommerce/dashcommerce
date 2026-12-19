/**
 * Provider-neutral subscription storage.
 *
 * Stripe subscriptions still go through `create.ts` and `lifecycle.ts`; this
 * module is the additive path for providers that manage billing themselves
 * (Flutterwave Payment Plans). It reuses the existing `Subscription` and
 * `SubscriptionInvoice` collections and their unique indexes, keyed on the
 * provider's subscription/plan id.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { money } from "../money";
import { sendSubscriptionStartedOnce, startsWithThisWrite } from "../emails/subscription-started";
import type { NormalizedPaymentEvent } from "../payment-provider/types";
import type {
	CurrencyCode,
	IsoDateTime,
	Subscription,
	SubscriptionInvoice,
	SubscriptionStatus,
} from "../types";
import { randomId } from "../util/ids";

type SubsStore = StorageCollection<Subscription>;
type InvoiceStore = StorageCollection<SubscriptionInvoice>;

export function providerSubsStore(ctx: PluginContext): SubsStore {
	return (ctx.storage as unknown as { subscriptions: SubsStore }).subscriptions;
}

function invoiceStore(ctx: PluginContext): InvoiceStore {
	return (ctx.storage as unknown as { subscription_invoices: InvoiceStore }).subscription_invoices;
}

/** Add a billing interval to an ISO date, clamping month-end. */
export function addSubscriptionInterval(
	start: IsoDateTime,
	interval: Subscription["interval"],
	count: number,
): IsoDateTime {
	const date = new Date(start);
	const n = Math.max(1, Math.trunc(count));
	if (interval === "day") {
		date.setUTCDate(date.getUTCDate() + n);
		return date.toISOString();
	}
	if (interval === "week") {
		date.setUTCDate(date.getUTCDate() + n * 7);
		return date.toISOString();
	}
	const months = interval === "year" ? n * 12 : n;
	const day = date.getUTCDate();
	date.setUTCDate(1);
	date.setUTCMonth(date.getUTCMonth() + months);
	const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
	date.setUTCDate(Math.min(day, lastDay));
	return date.toISOString();
}

function providerStorageKey(providerId: string, providerSubscriptionId: string): string {
	return `${providerId}:${providerSubscriptionId}`;
}

export async function findProviderSubscription(
	ctx: PluginContext,
	providerId: string,
	providerSubscriptionId: string,
): Promise<Subscription | null> {
	const result = await providerSubsStore(ctx).query({
		where: { stripeSubscriptionId: providerStorageKey(providerId, providerSubscriptionId) },
		limit: 1,
	});
	const row = result.items[0];
	if (!row) return null;
	const sub = { ...(row.data as Subscription), id: row.id };
	// Rows written before `providerId` existed are Stripe rows.
	if ((sub.providerId ?? "stripe") !== providerId) return null;
	return sub;
}

function refKey(providerId: string, providerSubscriptionRef: string): string {
	return `subscription-ref:${providerId}:${providerSubscriptionRef}`;
}

/**
 * Remember that the provider's own subscription id (`ref`) belongs to the
 * subscription core stores as `providerSubscriptionId`. Kept in KV rather
 * than on the row so it can be learnt before the row exists (Paystack can
 * send `subscription.create` before the first `charge.success`) and needs no
 * new storage index.
 */
export async function rememberProviderSubscriptionRef(
	ctx: PluginContext,
	providerId: string,
	providerSubscriptionRef: string,
	providerSubscriptionId: string,
): Promise<void> {
	const key = refKey(providerId, providerSubscriptionRef);
	if ((await ctx.kv.get<string>(key)) === providerSubscriptionId) return;
	await ctx.kv.set(key, providerSubscriptionId);
}

/** The local subscription for the provider's own subscription id, if core has learnt it. */
export async function findProviderSubscriptionByRef(
	ctx: PluginContext,
	providerId: string,
	providerSubscriptionRef: string,
): Promise<Subscription | null> {
	const providerSubscriptionId = await ctx.kv.get<string>(
		refKey(providerId, providerSubscriptionRef),
	);
	if (!providerSubscriptionId) return null;
	return findProviderSubscription(ctx, providerId, providerSubscriptionId);
}

export type ProviderSubscriptionEvent = Extract<
	NormalizedPaymentEvent,
	{ type: "subscription.updated" }
>;

/**
 * The local subscription an event is about: by the id core stores, else by
 * the provider's own id learnt from an earlier event (a failed Paystack
 * renewal names only the `SUB_…` code, not the plan).
 */
export async function findSubscriptionForEvent(
	ctx: PluginContext,
	event: ProviderSubscriptionEvent,
): Promise<Subscription | null> {
	const { providerId, providerSubscriptionId: id, providerSubscriptionRef: ref } = event;
	if (id && ref) await rememberProviderSubscriptionRef(ctx, providerId, ref, id);
	if (id) {
		const sub = await findProviderSubscription(ctx, providerId, id);
		if (sub) return sub;
	}
	return ref ? findProviderSubscriptionByRef(ctx, providerId, ref) : null;
}

/**
 * A trial still running. Some providers report a subscription whose first
 * charge is still to come as active (Paystack does, for one created with a
 * start date), so an `active` event leaves it trialing; the first paid
 * invoice makes it active.
 */
export function inTrial(sub: Subscription): boolean {
	return (
		sub.status === "trialing" &&
		sub.trialEndsAt !== undefined &&
		Date.parse(sub.trialEndsAt) > Date.now()
	);
}

/**
 * Store what a subscription event says on the local row. A cancelled
 * subscription stays cancelled (only an admin resume reopens it), and the
 * write retries when another update lands first.
 */
export async function applyProviderSubscriptionEvent(
	ctx: PluginContext,
	sub: Subscription,
	event: ProviderSubscriptionEvent,
): Promise<Subscription> {
	let result = sub;
	await updateProviderSubscription(ctx, sub.id, (current) => {
		result = { ...current, id: sub.id };
		if (current.status === "canceled") return;
		const canceledAt =
			event.status === "canceled" ? (event.canceledAt ?? new Date().toISOString()) : undefined;
		result = {
			...current,
			id: sub.id,
			status: inTrial(current) && event.status === "active" ? "trialing" : event.status,
			...(event.currentPeriodStart ? { currentPeriodStart: event.currentPeriodStart } : {}),
			...(event.currentPeriodEnd ? { currentPeriodEnd: event.currentPeriodEnd } : {}),
			...(event.cancelAtPeriodEnd !== undefined
				? { cancelAtPeriodEnd: event.cancelAtPeriodEnd }
				: {}),
			...(canceledAt ? { canceledAt } : {}),
			...(event.providerSubscriptionRef
				? { providerSubscriptionRef: event.providerSubscriptionRef }
				: {}),
			...(event.providerSubscriptionToken
				? { providerSubscriptionToken: event.providerSubscriptionToken }
				: {}),
			updatedAt: new Date().toISOString(),
		};
		return result;
	});
	return result;
}

/** Subscription events that arrived before their subscription, by provider and id. */
const PENDING_PREFIX = "subscription:pending:";
/** Long enough for any first payment to land; then the subscription isn't ours. */
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface PendingSubscriptionEvents {
	events: ProviderSubscriptionEvent[];
	createdAt: string;
	expiresAt: string;
}

function pendingKey(providerId: string, providerSubscriptionId: string): string {
	return `${PENDING_PREFIX}${providerId}:${providerSubscriptionId}`;
}

/**
 * Keep a subscription event whose subscription doesn't exist yet. Paystack
 * sends `subscription.create` in the same second as the first
 * `charge.success`, and core creates the subscription from that charge, so
 * the event can come first; dropping it loses the `SUB_…` code and token.
 * Kept under the id the charge also carries (the plan code), learnt from the
 * ref when the event names only that. Returns false when the event names no
 * id core can match, so it can't be kept.
 */
export async function holdProviderSubscriptionEvent(
	ctx: PluginContext,
	event: ProviderSubscriptionEvent,
): Promise<boolean> {
	const id =
		event.providerSubscriptionId ??
		(event.providerSubscriptionRef
			? await ctx.kv.get<string>(refKey(event.providerId, event.providerSubscriptionRef))
			: null);
	if (!id) return false;
	const key = pendingKey(event.providerId, id);
	const now = Date.now();
	const held = await ctx.kv.get<PendingSubscriptionEvents>(key);
	const live = held && Date.parse(held.expiresAt) > now ? held : null;
	const events = live?.events ?? [];
	if (!events.some((e) => e.providerEventId === event.providerEventId)) {
		// The provider's raw payload isn't needed to apply the event.
		events.push({ ...event, providerSubscriptionId: id, raw: null });
	}
	await ctx.kv.set(key, {
		events,
		createdAt: live?.createdAt ?? new Date(now).toISOString(),
		expiresAt: new Date(now + PENDING_TTL_MS).toISOString(),
	} satisfies PendingSubscriptionEvents);
	ctx.log.warn("Subscription event before its subscription; kept until the first payment", {
		providerId: event.providerId,
		providerSubscriptionId: id,
		providerEventId: event.providerEventId,
	});

	// The first payment may have created the subscription while this was
	// being kept, after it looked for kept events. Look once more.
	const late = await findProviderSubscription(ctx, event.providerId, id);
	if (late) await applyPendingProviderSubscriptionEvents(ctx, late);
	return true;
}

/**
 * Apply the events that arrived before this subscription, in the order they
 * came, then forget them. Never throws: a failure is logged and the events
 * are kept for a later attempt. Returns the row as it now is.
 */
export async function applyPendingProviderSubscriptionEvents(
	ctx: PluginContext,
	sub: Subscription,
): Promise<Subscription> {
	const providerId = sub.providerId ?? "stripe";
	const id = sub.providerSubscriptionId;
	if (!id) return sub;
	const key = pendingKey(providerId, id);
	let current = sub;
	try {
		const held = await ctx.kv.get<PendingSubscriptionEvents>(key);
		if (!held) return sub;
		if (Date.parse(held.expiresAt) > Date.now()) {
			for (const event of held.events) {
				current = await applyProviderSubscriptionEvent(ctx, current, event);
			}
		}
		await ctx.kv.delete(key);
	} catch (err) {
		ctx.log.error("Could not apply a subscription event that arrived before its subscription", {
			providerId,
			providerSubscriptionId: id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
	return current;
}

/** Forget kept subscription events whose subscription never appeared. */
export async function sweepExpiredPendingSubscriptionEvents(ctx: PluginContext): Promise<number> {
	const now = Date.now();
	let swept = 0;
	for (const row of await ctx.kv.list(PENDING_PREFIX)) {
		const held = row.value as PendingSubscriptionEvents | null;
		if (held && Date.parse(held.expiresAt) > now) continue;
		await ctx.kv.delete(row.key);
		swept += 1;
	}
	return swept;
}

export interface UpsertProviderSubscriptionInput {
	providerId: string;
	providerSubscriptionId: string;
	customerId: string;
	productId: string;
	variantId?: string;
	status: SubscriptionStatus;
	currency: CurrencyCode;
	/** Integer minor units. */
	unitAmount: number;
	quantity: number;
	interval: Subscription["interval"];
	intervalCount: number;
	currentPeriodStart?: IsoDateTime;
	currentPeriodEnd?: IsoDateTime;
	trialEndsAt?: IsoDateTime;
	cancelAtPeriodEnd?: boolean;
	canceledAt?: IsoDateTime;
	/** Integer minor units: what each renewal charges, when known. */
	renewalAmount?: number;
	/** The provider's own id and token, when the caller already has them. */
	providerSubscriptionRef?: string;
	providerSubscriptionToken?: string;
}

export async function upsertProviderSubscription(
	ctx: PluginContext,
	input: UpsertProviderSubscriptionInput,
): Promise<Subscription> {
	const existing = await findProviderSubscription(
		ctx,
		input.providerId,
		input.providerSubscriptionId,
	);
	const now = new Date().toISOString();
	const currentPeriodStart = input.currentPeriodStart ?? existing?.currentPeriodStart ?? now;
	const currentPeriodEnd =
		input.currentPeriodEnd ??
		existing?.currentPeriodEnd ??
		addSubscriptionInterval(currentPeriodStart, input.interval, input.intervalCount);

	const record: Subscription = {
		id: existing?.id ?? randomId(),
		stripeSubscriptionId: providerStorageKey(input.providerId, input.providerSubscriptionId),
		providerId: input.providerId,
		providerSubscriptionId: input.providerSubscriptionId,
		customerId: input.customerId,
		productId: input.productId,
		...(input.variantId ? { variantId: input.variantId } : {}),
		status: input.status,
		currency: input.currency,
		unitAmount: money(input.currency, input.unitAmount),
		quantity: input.quantity,
		interval: input.interval,
		intervalCount: input.intervalCount,
		...(input.renewalAmount !== undefined
			? { renewalAmount: money(input.currency, input.renewalAmount) }
			: existing?.renewalAmount
				? { renewalAmount: existing.renewalAmount }
				: {}),
		...(input.trialEndsAt ? { trialEndsAt: input.trialEndsAt } : {}),
		currentPeriodStart,
		currentPeriodEnd,
		cancelAtPeriodEnd: input.cancelAtPeriodEnd ?? existing?.cancelAtPeriodEnd ?? false,
		...(input.canceledAt ? { canceledAt: input.canceledAt } : {}),
		// Usually learnt from subscription events, not from the charge: keep
		// them. A card-check trial gets them when the provider creates it.
		...((input.providerSubscriptionRef ?? existing?.providerSubscriptionRef)
			? {
					providerSubscriptionRef:
						input.providerSubscriptionRef ?? existing?.providerSubscriptionRef,
				}
			: {}),
		...((input.providerSubscriptionToken ?? existing?.providerSubscriptionToken)
			? {
					providerSubscriptionToken:
						input.providerSubscriptionToken ?? existing?.providerSubscriptionToken,
				}
			: {}),
		createdAt: existing?.createdAt ?? now,
		updatedAt: now,
	};
	await providerSubsStore(ctx).put(record.id, record);
	if (startsWithThisWrite(existing, record)) {
		await sendSubscriptionStartedOnce(ctx, record);
	}
	if (input.providerSubscriptionRef) {
		await rememberProviderSubscriptionRef(
			ctx,
			input.providerId,
			input.providerSubscriptionRef,
			input.providerSubscriptionId,
		);
	}
	return record;
}

export interface RecordProviderInvoiceInput {
	subscription: Subscription;
	providerId: string;
	providerInvoiceId: string;
	/** Integer minor units. */
	amount: number;
	currency: CurrencyCode;
	status?: SubscriptionInvoice["status"];
	paidAt?: IsoDateTime;
	attemptCount?: number;
	/** When paid, the new billing period. */
	periodStart?: IsoDateTime;
	periodEnd?: IsoDateTime;
}

export async function recordProviderSubscriptionInvoice(
	ctx: PluginContext,
	input: RecordProviderInvoiceInput,
): Promise<SubscriptionInvoice> {
	const storageKey = `${input.providerId}:${input.providerInvoiceId}`;
	const existingResult = await invoiceStore(ctx).query({
		where: { stripeInvoiceId: storageKey },
		limit: 1,
	});
	const existing = existingResult.items[0];
	const existingInvoice = existing?.data as SubscriptionInvoice | undefined;
	const status = input.status ?? "paid";
	if (existingInvoice?.status === "paid" && status === "paid") {
		await applyProviderInvoicePeriod(ctx, existingInvoice);
		return { ...existingInvoice, id: existing?.id ?? existingInvoice.id };
	}
	const id = existing?.id ?? randomId();
	const now = new Date().toISOString();
	const periodStart =
		status === "paid" ? (input.periodStart ?? input.subscription.currentPeriodStart) : undefined;
	const periodEnd = periodStart
		? (input.periodEnd ??
			addSubscriptionInterval(
				periodStart,
				input.subscription.interval,
				input.subscription.intervalCount,
			))
		: undefined;

	const invoice: SubscriptionInvoice = {
		id,
		stripeInvoiceId: storageKey,
		providerId: input.providerId,
		providerInvoiceId: input.providerInvoiceId,
		subscriptionId: input.subscription.id,
		amount: money(input.currency, input.amount),
		status,
		...(status === "paid" ? { paidAt: input.paidAt ?? now, periodStart, periodEnd } : {}),
		attemptCount: input.attemptCount ?? 0,
		createdAt: existingInvoice?.createdAt ?? now,
	};
	// Freeze the period before updating the subscription so a replay can
	// finish applying it without extending a second time.
	await invoiceStore(ctx).put(id, invoice);
	await applyProviderInvoicePeriod(ctx, invoice);
	return invoice;
}

export async function updateProviderSubscription(
	ctx: PluginContext,
	id: string,
	change: (current: Subscription) => Subscription | undefined,
): Promise<void> {
	const store = providerSubsStore(ctx) as SubsStore & {
		getVersioned?(id: string): Promise<{ value: Subscription; revision: string } | null>;
		compareAndSet?(
			id: string,
			revision: string,
			value: Subscription,
		): Promise<{ applied: boolean }>;
	};
	if (!store.getVersioned || !store.compareAndSet) {
		const current = await store.get(id);
		if (!current) throw new Error(`Subscription ${id} is missing`);
		const next = change(current);
		if (next) await store.put(id, next);
		return;
	}
	for (let attempt = 0; attempt < 3; attempt++) {
		const snapshot = await store.getVersioned(id);
		if (!snapshot) throw new Error(`Subscription ${id} is missing`);
		const next = change(snapshot.value);
		if (!next) return;
		if ((await store.compareAndSet(id, snapshot.revision, next)).applied) return;
	}
	throw new Error(`Subscription ${id} changed during update`);
}

async function applyProviderInvoicePeriod(
	ctx: PluginContext,
	invoice: SubscriptionInvoice,
): Promise<void> {
	const { periodStart, periodEnd } = invoice;
	if (invoice.status !== "paid" || !periodStart || !periodEnd) return;
	await updateProviderSubscription(ctx, invoice.subscriptionId, (subscription) => {
		if (
			subscription.status === "canceled" ||
			Date.parse(subscription.currentPeriodEnd) >= Date.parse(periodEnd)
		)
			return;
		return {
			...subscription,
			status: "active",
			currentPeriodStart: periodStart,
			currentPeriodEnd: periodEnd,
			updatedAt: new Date().toISOString(),
		};
	});
}
