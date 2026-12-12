/**
 * Free trials started with a card check, for providers that can't start a
 * trial on their own checkout (`capabilities.subscriptionTrials:
 * "card_check"`, Paystack).
 *
 * The shopper pays a small card check instead of the first payment. Core
 * creates the trial order for 0 (the check is not revenue), then:
 *
 *   1. asks the provider to start the subscription, billing first when the
 *      trial ends (`startTrialSubscription`), and links it to the order;
 *   2. refunds the card check.
 *
 * Progress is kept on the order (`metadata.cardCheck`) so a webhook retry,
 * the thank-you page's return check and the cron sweep can each pick up
 * where the last one stopped. Unfinished trials are listed in KV under
 * {@link PENDING_PREFIX} for the sweep; after {@link RETRY_WINDOW_MS} the
 * sweep stops, refunds the check if it still can, and leaves the merchant
 * an alert on the order.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { restoreOrderItems } from "../inventory/restore";
import { loadOrderItems } from "../orders/create";
import { loadPaymentProviderCredentials } from "../payment-provider/credentials";
import { isTrialNotPossibleError } from "../payment-provider/errors";
import { getPaymentProvider } from "../payment-provider/registry";
import type {
	PaymentProvider,
	PaymentProviderCredentials,
	ProviderSubscriptionInfo,
} from "../payment-provider/types";
import type { Order } from "../types";
import { randomId } from "../util/ids";
import { isUniqueViolation } from "../util/storage";

/** Where a card-check trial has got to, saved as the order's `metadata.cardCheck`. */
export interface CardCheckRecord {
	/** The card check's payment reference at the provider. */
	reference: string;
	/** Integer minor units. */
	amount: number;
	currency: string;
	paidAt: string;
	trialEndsAt: string;
	/**
	 * `pending`: not started yet (or the last try failed and will be
	 * retried). `started`: the provider's subscription exists and is linked.
	 * `not_possible`: the card can't be billed later; the order is
	 * cancelled. `failed`: still not started when retries ran out.
	 */
	subscription: "pending" | "started" | "not_possible" | "failed";
	/**
	 * `pending`: not refunded yet (or the last try failed and will be
	 * retried). `requested`: the provider accepted the refund.
	 * `succeeded`: the provider says the money went back. `failed`: the
	 * provider failed the refund, or retries ran out; refund it by hand.
	 */
	refund: "pending" | "requested" | "succeeded" | "failed";
	providerRefundId?: string;
	attempts: number;
	nextAttemptAt?: string;
	lastError?: string;
	/** For the shopper, when the trial couldn't start. */
	shopperMessage?: string;
}

const PENDING_PREFIX = "card-check:pending:";
const REFUND_PREFIX = "card-check:refund:";
/** How long the sweep keeps trying to start a trial or refund its card check. */
export const RETRY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
/** Waits between sweep tries: 5 minutes, then longer, then hourly. */
const BACKOFF_MS = [5, 15, 60].map((m) => m * 60 * 1000);
/** A claim older than this is from a caller that died mid-way; take it over. */
const CLAIM_STALE_MS = 2 * 60 * 1000;

const NOT_POSSIBLE_MESSAGE = "This card can't be saved for renewals. Please try another card.";

export function cardCheckOf(
	order: Pick<Order, "metadata"> | null | undefined,
): CardCheckRecord | undefined {
	const value = order?.metadata?.cardCheck;
	return value && typeof value === "object" ? (value as CardCheckRecord) : undefined;
}

/** The card check to save on a new trial order. */
export function newCardCheck(input: {
	reference: string;
	amount: number;
	currency: string;
	trialDays: number;
	paidAt?: string;
}): CardCheckRecord {
	const paidAt = input.paidAt ?? new Date().toISOString();
	return {
		reference: input.reference,
		amount: input.amount,
		currency: input.currency.toUpperCase(),
		paidAt,
		trialEndsAt: new Date(Date.parse(paidAt) + input.trialDays * 86_400_000).toISOString(),
		subscription: "pending",
		refund: "pending",
		attempts: 0,
	};
}

/** Links the provider's subscription to the order; core's webhook supplies it. */
export type LinkTrialSubscription = (order: Order, info: ProviderSubscriptionInfo) => Promise<void>;

/** Thrown when starting the trial failed and should be tried again. */
export class TrialStartPending extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "TrialStartPending";
	}
}

type ClaimStore = StorageCollection<{
	id: string;
	stripeEventId: string;
	type: string;
	createdAt: string;
}>;

function claims(ctx: PluginContext): ClaimStore {
	return (ctx.storage as unknown as { stripe_events: ClaimStore }).stripe_events;
}

/**
 * One caller at a time per order: the webhook and the thank-you page can
 * both reach a new trial at once, and two `startTrialSubscription` calls
 * racing could each create a subscription. Same unique-row claim as order
 * creation.
 */
async function claim(ctx: PluginContext, orderId: string): Promise<string | null> {
	const key = `card-check:${orderId}`;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const id = randomId();
		try {
			await claims(ctx).put(id, {
				id,
				stripeEventId: key,
				type: "card-check",
				createdAt: new Date().toISOString(),
			});
			return id;
		} catch (err) {
			if (!isUniqueViolation(err)) throw err;
		}
		const held = (await claims(ctx).query({ where: { stripeEventId: key }, limit: 1 })).items[0];
		if (!held) continue;
		if (Date.now() - Date.parse(held.data.createdAt) < CLAIM_STALE_MS) return null;
		await claims(ctx).delete(held.id);
	}
	return null;
}

async function release(ctx: PluginContext, claimId: string): Promise<void> {
	try {
		await claims(ctx).delete(claimId);
	} catch (err) {
		ctx.log.error("Could not release the card-check claim", {
			claimId,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

function ordersStore(ctx: PluginContext): StorageCollection<Order> {
	return (ctx.storage as unknown as { orders: StorageCollection<Order> }).orders;
}

async function saveCheck(
	ctx: PluginContext,
	orderId: string,
	change: (check: CardCheckRecord) => CardCheckRecord,
	orderChange?: (order: Order) => Order,
): Promise<{ order: Order; check: CardCheckRecord }> {
	const store = ordersStore(ctx);
	const latest = await store.get(orderId);
	if (!latest) throw new Error(`Order ${orderId} is missing`);
	const current = cardCheckOf(latest);
	if (!current) throw new Error(`Order ${orderId} has no card check`);
	const check = change(current);
	const base = orderChange ? orderChange(latest) : latest;
	const order: Order = {
		...base,
		id: orderId,
		metadata: { ...base.metadata, cardCheck: check },
		updatedAt: new Date().toISOString(),
	};
	await store.put(orderId, order);
	return { order, check };
}

function errorText(err: unknown): string {
	const message = err instanceof Error ? err.message : String(err);
	const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : undefined;
	return cause && cause !== message ? `${message}: ${cause}` : message;
}

function nextAttempt(attempts: number): string {
	const wait = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)] ?? 3_600_000;
	return new Date(Date.now() + wait).toISOString();
}

function expired(check: CardCheckRecord): boolean {
	return Date.now() - Date.parse(check.paidAt) > RETRY_WINDOW_MS;
}

function finished(check: CardCheckRecord): boolean {
	return check.subscription !== "pending" && check.refund !== "pending";
}

async function cancelTrialOrder(ctx: PluginContext, order: Order): Promise<Order> {
	try {
		await restoreOrderItems(ctx, await loadOrderItems(ctx, order.id), "order_cancelled", {
			note: "Free trial could not start",
		});
	} catch (err) {
		ctx.log.warn("Stock restore for a trial that could not start was skipped", {
			orderId: order.id,
			error: errorText(err),
		});
	}
	const now = new Date().toISOString();
	return { ...order, status: "cancelled", cancelledAt: now };
}

async function refundCheck(
	ctx: PluginContext,
	provider: PaymentProvider,
	credentials: PaymentProviderCredentials,
	order: Order,
	check: CardCheckRecord,
	giveUp: boolean,
): Promise<CardCheckRecord> {
	try {
		const result = await provider.refund(
			ctx,
			{
				paymentReference: check.reference,
				// Fixed per order, so a retry never refunds the check twice.
				refundRequestId: `cardcheck-${order.id}`,
				amount: check.amount,
				currency: check.currency,
				reason: "Card check for a free trial",
				metadata: { orderId: order.id, kind: "card_check" },
			},
			credentials,
		);
		await ctx.kv.set(`${REFUND_PREFIX}${provider.id}:${result.providerRefundId}`, order.id);
		const refund =
			result.status === "succeeded"
				? "succeeded"
				: result.status === "failed"
					? "failed"
					: "requested";
		if (refund === "failed") {
			ctx.log.error("The provider failed the card check refund; refund it by hand", {
				orderId: order.id,
				providerId: provider.id,
				reference: check.reference,
			});
		}
		return { ...check, refund, providerRefundId: result.providerRefundId };
	} catch (err) {
		ctx.log.error("Could not refund a free trial's card check", {
			orderId: order.id,
			providerId: provider.id,
			reference: check.reference,
			error: errorText(err),
		});
		return { ...check, refund: giveUp ? "failed" : "pending", lastError: errorText(err) };
	}
}

/**
 * Take a card-check trial as far as it will go: start the subscription,
 * then refund the check. Safe to call again at any point. Throws
 * {@link TrialStartPending} when the subscription couldn't be started yet
 * and should be tried again (the webhook answers 500 so the provider
 * redelivers; the sweep tries later), unless retries have run out.
 */
export async function finishCardCheckTrial(
	ctx: PluginContext,
	input: {
		order: Order;
		provider: PaymentProvider;
		credentials: PaymentProviderCredentials;
		link: LinkTrialSubscription;
	},
): Promise<CardCheckRecord | undefined> {
	const { provider, credentials, link } = input;
	const claimId = await claim(ctx, input.order.id);
	if (!claimId) return cardCheckOf(input.order);
	try {
		const order = (await ordersStore(ctx).get(input.order.id)) ?? input.order;
		let check = cardCheckOf(order);
		if (!check || finished(check)) return check;
		let current: Order = { ...order, id: input.order.id };
		let retry: unknown;

		if (check.subscription === "pending") {
			try {
				if (!provider.startTrialSubscription) {
					throw new Error(`${provider.label} can't start a free trial`);
				}
				const info = await provider.startTrialSubscription(
					ctx,
					{
						paymentReference: check.reference,
						trialEndsAt: check.trialEndsAt,
						customerEmail: current.customerEmail,
						currency: check.currency,
					},
					credentials,
				);
				await link(current, {
					...info,
					status: "trialing",
					trialEndsAt: check.trialEndsAt,
					currentPeriodStart: check.paidAt,
					currentPeriodEnd: check.trialEndsAt,
				});
				({ order: current, check } = await saveCheck(ctx, current.id, (c) => ({
					...c,
					subscription: "started",
					lastError: undefined,
				})));
			} catch (err) {
				if (isTrialNotPossibleError(err)) {
					ctx.log.warn("A free trial could not start; refunding its card check", {
						orderId: current.id,
						providerId: provider.id,
						reason: err.message,
					});
					({ order: current, check } = await saveCheck(
						ctx,
						current.id,
						(c) => ({
							...c,
							subscription: "not_possible",
							lastError: err.message,
							shopperMessage: NOT_POSSIBLE_MESSAGE,
						}),
						(o) => o,
					));
					current = await cancelTrialOrder(ctx, current);
					({ order: current, check } = await saveCheck(
						ctx,
						current.id,
						(c) => c,
						() => current,
					));
				} else {
					const giveUp = expired(check);
					ctx.log.error(
						giveUp
							? "A free trial was still not started when retries ran out"
							: "Could not start a free trial's subscription; will retry",
						{ orderId: current.id, providerId: provider.id, error: errorText(err) },
					);
					({ order: current, check } = await saveCheck(ctx, current.id, (c) => ({
						...c,
						subscription: giveUp ? "failed" : "pending",
						attempts: c.attempts + 1,
						nextAttemptAt: nextAttempt(c.attempts),
						lastError: errorText(err),
					})));
					if (!giveUp) retry = err;
				}
			}
		}

		// The check is refunded once the trial has started, or once it's
		// clear it won't.
		if (check.subscription !== "pending" && check.refund === "pending") {
			const refunded = await refundCheck(
				ctx,
				provider,
				credentials,
				current,
				check,
				expired(check),
			);
			({ order: current, check } = await saveCheck(ctx, current.id, () => ({
				...refunded,
				...(refunded.refund === "pending"
					? { attempts: refunded.attempts + 1, nextAttemptAt: nextAttempt(refunded.attempts) }
					: {}),
			})));
		}

		const pendingKey = `${PENDING_PREFIX}${current.id}`;
		if (finished(check)) await ctx.kv.delete(pendingKey);
		else await ctx.kv.set(pendingKey, { providerId: provider.id, paidAt: check.paidAt });

		if (retry)
			throw new TrialStartPending(`Free trial for order ${current.id} not started yet`, {
				cause: retry,
			});
		return check;
	} finally {
		await release(ctx, claimId);
	}
}

/**
 * The cron sweep: retry unfinished card-check trials whose next try is due.
 * Returns how many it tried.
 */
export async function sweepCardCheckTrials(
	ctx: PluginContext,
	link: LinkTrialSubscription,
): Promise<number> {
	let tried = 0;
	for (const row of await ctx.kv.list(PENDING_PREFIX)) {
		const orderId = row.key.slice(PENDING_PREFIX.length);
		const order = await ordersStore(ctx).get(orderId);
		const check = cardCheckOf(order);
		if (!order || !check || finished(check)) {
			await ctx.kv.delete(row.key);
			continue;
		}
		if (check.nextAttemptAt && Date.parse(check.nextAttemptAt) > Date.now() && !expired(check)) {
			continue;
		}
		const provider = order.providerId ? getPaymentProvider(order.providerId) : undefined;
		const credentials = provider ? await loadPaymentProviderCredentials(ctx.kv, provider.id) : null;
		if (!provider || !credentials) {
			ctx.log.warn("Card-check trial waiting for its payment provider", {
				orderId,
				providerId: order.providerId,
			});
			continue;
		}
		tried += 1;
		try {
			await finishCardCheckTrial(ctx, {
				order: { ...order, id: orderId },
				provider,
				credentials,
				link,
			});
		} catch (err) {
			if (!(err instanceof TrialStartPending)) {
				ctx.log.error("Card-check trial sweep failed", { orderId, error: errorText(err) });
			}
		}
	}
	return tried;
}

/**
 * A provider refund update for a card check. Returns false when the refund
 * isn't one (the caller then treats it as an ordinary refund).
 */
export async function applyCardCheckRefundUpdate(
	ctx: PluginContext,
	update: {
		providerId: string;
		providerRefundId: string;
		status: "pending" | "succeeded" | "failed";
	},
): Promise<boolean> {
	const orderId = await ctx.kv.get<string>(
		`${REFUND_PREFIX}${update.providerId}:${update.providerRefundId}`,
	);
	if (!orderId) return false;
	if (update.status === "pending") return true;
	const order = await ordersStore(ctx).get(orderId);
	const check = cardCheckOf(order);
	if (!check || check.refund === update.status) return true;
	if (update.status === "failed") {
		ctx.log.error("The provider failed a free trial's card check refund; refund it by hand", {
			orderId,
			providerId: update.providerId,
			reference: check.reference,
		});
	}
	await saveCheck(ctx, orderId, (c) => ({
		...c,
		refund: update.status as CardCheckRecord["refund"],
	}));
	return true;
}
