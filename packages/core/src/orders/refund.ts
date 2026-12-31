/**
 * Order refund flow.
 *
 *   admin UI / webhook
 *        │
 *        ▼
 *   refundOrder()
 *        │
 *        ├─→ PaymentProvider.refund (idempotency-keyed by refundRequestId)
 *        ├─→ refunds.put (unique-indexed on stripeRefundId)
 *        ├─→ inventory.restore (when restock; all lines if none listed)
 *        ├─→ order.status / paymentStatus / refundedTotal update
 *        └─→ refund email
 *
 * The function is idempotent *if the caller supplies a stable
 * `idempotencyKey`* — typically `refund:{orderId}:{stripeRefundId|uuid}`.
 * For webhook-driven paths (charge.refunded) we can safely short-circuit
 * on the unique-index conflict against `stripeRefundId`.
 */

import type { PluginContext, StorageCollection } from "emdash";
import {
	restoreForOrderItem,
	restoreOrderItems,
	reverseRestockForRefund,
} from "../inventory/restore";
import { CurrencyMismatchError, type Money, add, money } from "../money";
import {
	RefundRefusedError,
	loadPaymentProviderCredentials,
	requirePaymentProvider,
} from "../payment-provider";
import type { StripeClientOptions } from "../stripe/client";
import type { StripeRefund } from "../stripe/refunds";
import type { Order, OrderStatus, Refund } from "../types";
import { randomId } from "../util/ids";
import { isUniqueViolation } from "../util/storage";
import { loadOrder, loadOrderItems, refundsStore } from "./create";
import { emitOrderRefunded } from "./integration-events";
import { PAY_ON_DELIVERY } from "./pay-on-delivery";
import { sendRefundReceipt } from "./receipt";
import { deriveOrderStatusFromRefunds, derivePaymentStatus } from "./status";

type OrdersStore = StorageCollection<Order>;
function ordersStore(ctx: PluginContext): OrdersStore {
	return (ctx.storage as unknown as { orders: OrdersStore }).orders;
}

export interface LineItemRefund {
	orderItemId: string;
	quantity: number;
	amount: Money;
}

export interface RefundOrderInput {
	orderId: string;
	amount: Money;
	reason?: string;
	lineItemRefunds?: LineItemRefund[];
	restock?: boolean;
	createdByUserId?: string;
	/**
	 * Ignored. Credentials always load from KV via
	 * `loadPaymentProviderCredentials(order.providerId)` so a Stripe key
	 * is never handed to a non-Stripe adapter (and a non-Stripe order
	 * can refund without Stripe configured).
	 */
	client?: StripeClientOptions;
	/**
	 * Stable refund request id used as the provider idempotency key.
	 * Must be unique per refund attempt — not derived only from
	 * paymentReference + amount, or two legitimate same-amount partials
	 * would collapse.
	 */
	idempotencyKey: string;
}

async function findRefundByRequestId(
	ctx: PluginContext,
	refundRequestId: string,
): Promise<Refund | null> {
	const result = await refundsStore(ctx).query({
		where: { refundRequestId },
		limit: 1,
	});
	const row = result.items[0];
	return row ? { ...(row.data as Refund), id: row.id } : null;
}

export async function refundOrder(ctx: PluginContext, input: RefundOrderInput): Promise<Refund> {
	const order = await loadOrder(ctx, input.orderId);
	if (!order) throw new Error(`Order ${input.orderId} not found`);

	const refundRequestId = input.idempotencyKey.trim();
	if (!refundRequestId) {
		throw new RefundRefusedError("Refund requires an explicit refundRequestId / idempotencyKey");
	}

	if (order.currency !== input.amount.currency) {
		throw new RefundRefusedError(
			new CurrencyMismatchError(order.currency, input.amount.currency).message,
		);
	}
	if (input.amount.amount <= 0) {
		throw new RefundRefusedError("Refund amount must be > 0");
	}
	// Look up retries before checking the balance, which the original
	// request may already have reduced.
	const existing = await findRefundByRequestId(ctx, refundRequestId);
	if (existing) {
		if (existing.orderId !== order.id) {
			throw new RefundRefusedError("Refund request id belongs to a different order");
		}
		ctx.log.info("Refund already recorded for this request id; returning it", {
			refundId: existing.id,
			orderId: order.id,
			refundRequestId,
		});
		return restockRecordedRefund(ctx, existing, input);
	}

	if (order.providerId !== "flutterwave") return applyOrderRefund(ctx, order, input);
	return refundFlutterwaveOrder(ctx, order, { ...input, idempotencyKey: refundRequestId });
}

const REFUND_LEASE_MS = 120_000;
const REFUND_REVIEW =
	"A Flutterwave refund is awaiting provider verification. Retry the original refund request.";

interface FlutterwaveRefundDispatch {
	orderId: string;
	fingerprint: string;
	leasedUntil: number;
}

async function refundFlutterwaveOrder(
	ctx: PluginContext,
	order: Order,
	input: RefundOrderInput,
): Promise<Refund> {
	const request = JSON.stringify([
		input.idempotencyKey,
		order.paymentReference ?? order.stripePaymentIntentId,
		input.amount,
		input.reason ?? "",
		Boolean(input.restock),
		input.lineItemRefunds ?? [],
	]);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request));
	const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	const store = (
		ctx.storage as unknown as {
			refund_dispatches: StorageCollection<FlutterwaveRefundDispatch>;
		}
	).refund_dispatches;
	const [{ id: previousId, data: previous } = {}] = (
		await store.query({ where: { orderId: order.id }, limit: 1 })
	).items;
	if (previous && (previous.fingerprint !== fingerprint || previous.leasedUntil > Date.now())) {
		throw new Error(REFUND_REVIEW);
	}
	const id = previousId ?? randomId();
	const reservation = { orderId: order.id, fingerprint, leasedUntil: Date.now() + REFUND_LEASE_MS };
	let mayDispatch = !previous;
	if (mayDispatch) {
		try {
			// A unique order id lets exactly one caller reserve a new dispatch.
			await store.put(id, reservation);
		} catch (error) {
			if (isUniqueViolation(error)) throw new Error(REFUND_REVIEW);
			throw error;
		}
	}
	const resultKey = `refund-dispatch-result:${id}`;
	let unresolved = !mayDispatch;
	try {
		const current = await reloadRefundOrder(ctx, order);
		const recorded = await findRefundByRequestId(ctx, input.idempotencyKey);
		if (recorded) {
			if (recorded.orderId !== order.id)
				throw new RefundRefusedError("Refund request id belongs to a different order");
			return restockRecordedRefund(ctx, recorded, input);
		}
		const refund = await applyOrderRefund(ctx, current, input, async () => {
			const known = await ctx.kv.get<StripeRefund>(resultKey);
			if (known) return known;
			const result = await providerRefundWithDedup(ctx, current, input, async () => {
				if (!mayDispatch || reservation.leasedUntil <= Date.now() || !(await store.get(id))) {
					throw new Error(REFUND_REVIEW);
				}
				mayDispatch = false;
				unresolved = true;
			});
			unresolved = true;
			await ctx.kv.set(resultKey, result);
			return result;
		});
		unresolved = false;
		return refund;
	} catch (error) {
		if (unresolved) throw new Error(REFUND_REVIEW, { cause: error });
		throw error;
	} finally {
		try {
			if (!unresolved) {
				await store.delete(id);
				await ctx.kv.delete(resultKey);
			} else if (!previous && reservation.leasedUntil > Date.now() && (await store.get(id))) {
				await store.put(id, { ...reservation, leasedUntil: 0 });
			}
		} catch {
			ctx.log.warn("Could not release Flutterwave refund reservation", { orderId: order.id });
		}
	}
}

/**
 * Optional restock. Line quantities win when present. With none, a full
 * remaining-balance refund restores every line the order actually debited.
 * A partial refund without quantities leaves stock unchanged (the admin
 * form does not send line lists).
 */
async function restockRefund(
	ctx: PluginContext,
	orderId: string,
	refund: Refund,
	input: RefundOrderInput,
	fullRefund: boolean,
): Promise<void> {
	const items = await loadOrderItems(ctx, orderId);
	if (input.lineItemRefunds?.length) {
		const byId = new Map(items.map((it) => [it.id, it]));
		for (const li of input.lineItemRefunds) {
			const orderItem = byId.get(li.orderItemId);
			if (!orderItem) continue;
			if (li.quantity <= 0) continue;
			try {
				await restoreForOrderItem(ctx, {
					orderItem,
					quantity: li.quantity,
					reason: "refund",
					refundId: refund.id,
				});
			} catch (err) {
				ctx.log.warn("Stock restore failed during refund", {
					refundId: refund.id,
					orderItemId: li.orderItemId,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	} else if (fullRefund) {
		await restoreOrderItems(ctx, items, "refund", { refundId: refund.id });
	} else {
		ctx.log.warn("Partial refund with Restock and no line quantities; stock unchanged", {
			refundId: refund.id,
			orderId,
			amount: refund.amount.amount,
		});
	}
}

/**
 * A refund the webhook recorded first is written with `restocked: false`,
 * because the webhook can't know what the admin asked for. When the admin's
 * own request (or its retry) comes back to that record with Restock ticked,
 * restock it once here and mark it.
 */
async function restockRecordedRefund(
	ctx: PluginContext,
	recorded: Refund,
	input: RefundOrderInput,
): Promise<Refund> {
	if (!input.restock || recorded.restocked || recorded.status === "failed") return recorded;
	const order = await loadOrder(ctx, recorded.orderId);
	if (!order) return recorded;
	const marked: Refund = {
		...recorded,
		restocked: true,
		...(input.lineItemRefunds && !recorded.lineItemRefunds
			? { lineItemRefunds: input.lineItemRefunds }
			: {}),
	};
	// Mark first, so a second retry can't restock the same refund again.
	await refundsStore(ctx).put(recorded.id, marked);
	await restockRefund(
		ctx,
		order.id,
		marked,
		input,
		order.refundedTotal.amount >= order.paidTotal.amount,
	);
	return marked;
}

async function reloadRefundOrder(ctx: PluginContext, order: Order): Promise<Order> {
	const current = await loadOrder(ctx, order.id);
	if (
		!current ||
		current.providerId !== order.providerId ||
		(current.paymentReference ?? current.stripePaymentIntentId) !==
			(order.paymentReference ?? order.stripePaymentIntentId)
	) {
		throw new RefundRefusedError(
			"The refund payment reference changed. Reload the order before refunding.",
		);
	}
	return current;
}

async function refundByProviderId(
	ctx: PluginContext,
	providerRefundId: string,
): Promise<Refund | null> {
	const result = await refundsStore(ctx).query({
		where: { stripeRefundId: providerRefundId },
		limit: 1,
	});
	const row = result.items[0];
	return row ? { ...(row.data as Refund), id: row.id } : null;
}

async function applyOrderRefund(
	ctx: PluginContext,
	order: Order,
	input: RefundOrderInput,
	getProviderRefund = () => providerRefundWithDedup(ctx, order, input),
): Promise<Refund> {
	const remaining = order.paidTotal.amount - order.refundedTotal.amount;
	if (input.amount.amount > remaining) {
		throw new RefundRefusedError(
			`Refund ${input.amount.amount} exceeds remaining refundable ${remaining}`,
		);
	}

	// Record a refund only after the provider confirms it exists.
	const stripeRefund = await getProviderRefund();

	// A webhook may already have recorded this provider refund (its answer to
	// us was lost, then the retry found it at the provider). Count it once.
	const recorded = await refundByProviderId(ctx, stripeRefund.id);
	if (recorded) {
		if (recorded.orderId !== order.id) {
			throw new Error(`Provider refund ${stripeRefund.id} is recorded on another order`);
		}
		const refundRequestId = input.idempotencyKey.trim();
		if (recorded.refundRequestId) return restockRecordedRefund(ctx, recorded, input);
		const linked = { ...recorded, refundRequestId };
		await refundsStore(ctx).put(recorded.id, linked);
		return restockRecordedRefund(ctx, linked, input);
	}

	// Persist refund row (unique-indexed on stripeRefundId).
	const refundId = randomId();
	const refund: Refund = {
		id: refundId,
		orderId: order.id,
		amount: input.amount,
		...(input.reason ? { reason: input.reason } : {}),
		status:
			stripeRefund.status === "succeeded"
				? "succeeded"
				: stripeRefund.status === "failed"
					? "failed"
					: "pending",
		stripeRefundId: stripeRefund.id,
		refundRequestId: input.idempotencyKey.trim(),
		...(input.lineItemRefunds ? { lineItemRefunds: input.lineItemRefunds } : {}),
		restocked: Boolean(input.restock) && stripeRefund.status !== "failed",
		orderStatusBefore: order.status,
		createdAt: new Date().toISOString(),
		...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
	};
	await refundsStore(ctx).put(refundId, refund);

	// A refund the provider failed straight away moves no money: keep the
	// row for the record, but leave stock, totals and the customer alone.
	if (refund.status === "failed") {
		ctx.log.error("Refund failed at the payment provider; the order is unchanged", {
			refundId: refund.id,
			orderId: order.id,
		});
		return refund;
	}

	if (input.restock) {
		const remaining = order.paidTotal.amount - order.refundedTotal.amount;
		await restockRefund(ctx, order.id, refund, input, input.amount.amount >= remaining);
	}

	// Update order totals + status.
	const newRefundedTotal = add(order.refundedTotal, input.amount);
	const paymentStatus = derivePaymentStatus(order.paidTotal.amount, newRefundedTotal.amount);
	const status = deriveOrderStatusFromRefunds(
		order.status,
		order.paidTotal.amount,
		newRefundedTotal.amount,
	);
	const updatedOrder: Order = {
		...order,
		refundedTotal: newRefundedTotal,
		paymentStatus,
		status,
		updatedAt: new Date().toISOString(),
	};
	await ordersStore(ctx).put(order.id, updatedOrder);

	// Email.
	await sendRefundReceipt(ctx, updatedOrder, refund);

	await emitOrderRefunded(ctx, updatedOrder, refund.id, {
		amount: refund.amount,
		stripeRefundId: refund.stripeRefundId,
	});

	return refund;
}

/**
 * Call Stripe and guard against webhook-driven double-refund. Checks
 * refunds collection for an existing row matching stripeRefundId before
 * any new API call. Stripe's own Idempotency-Key protects against retry
 * races.
 */
async function providerRefundWithDedup(
	ctx: PluginContext,
	order: Order,
	input: RefundOrderInput,
	beforeDispatch?: () => Promise<void>,
): Promise<StripeRefund> {
	const providerId = order.providerId ?? "stripe";
	// The shop hands this money back itself; the refund only records it.
	if (providerId === PAY_ON_DELIVERY) {
		return {
			id: `${PAY_ON_DELIVERY}_${input.idempotencyKey.trim()}`,
			amount: input.amount.amount,
			currency: input.amount.currency.toLowerCase(),
			status: "succeeded",
			payment_intent: order.paymentReference,
		} as StripeRefund;
	}
	let provider: ReturnType<typeof requirePaymentProvider>;
	try {
		provider = requirePaymentProvider(providerId);
	} catch (err) {
		throw new RefundRefusedError(err instanceof Error ? err.message : String(err), { cause: err });
	}
	if (provider.capabilities?.splitRefunds === false) {
		const isSplit =
			Boolean(order.providerSplits) ||
			(order.providerSplitRequested ??
				(provider.capabilities.splits === true &&
					(await loadOrderItems(ctx, order.id)).some((item) => item.vendorId)));
		if (isSplit) {
			throw new RefundRefusedError(
				`${provider.label} cannot refund split payments from DashCommerce. Refund this order in the ${provider.label} dashboard.`,
			);
		}
	}
	const creds = await loadPaymentProviderCredentials(ctx.kv, providerId);
	if (!creds) {
		throw new RefundRefusedError(`Payment provider "${providerId}" is not configured`);
	}
	const paymentReference = order.paymentReference ?? order.stripePaymentIntentId;
	if (!paymentReference) {
		throw new RefundRefusedError(`Order ${order.id} has no paymentReference to refund`);
	}
	if (!input.idempotencyKey.trim()) {
		throw new RefundRefusedError("Refund requires an explicit refundRequestId / idempotencyKey");
	}
	const result = await provider.refund(
		ctx,
		{
			paymentReference,
			refundRequestId: input.idempotencyKey,
			amount: input.amount.amount,
			currency: input.amount.currency,
			reason: input.reason,
			metadata: { orderId: order.id, orderNumber: order.orderNumber },
			...(beforeDispatch ? { beforeDispatch } : {}),
		},
		creds,
	);
	return {
		id: result.providerRefundId,
		amount: result.amount,
		currency: result.currency,
		status:
			result.status === "succeeded"
				? "succeeded"
				: result.status === "failed"
					? "failed"
					: "pending",
		payment_intent: paymentReference,
	};
}

/**
 * Webhook-driven refund path: we already received the Stripe Refund object
 * from `charge.refunded`. Persist it, do the restock/update, but skip the
 * Stripe API call.
 */
export async function recordRefundFromWebhook(
	ctx: PluginContext,
	order: Order,
	stripeRefund: StripeRefund,
): Promise<Refund | null> {
	// Dedup on stripeRefundId.
	const existingRow = await refundsStore(ctx).query({
		where: { stripeRefundId: stripeRefund.id },
		limit: 1,
	});
	if (existingRow.items[0]) {
		const prev = existingRow.items[0];
		return { ...(prev.data as Refund), id: prev.id };
	}

	const amount: Money = {
		currency: stripeRefund.currency.toUpperCase(),
		amount: stripeRefund.amount,
	};
	if (amount.currency !== order.currency) {
		ctx.log.error("Refund currency mismatch with order", {
			refundId: stripeRefund.id,
			orderId: order.id,
			refundCurrency: amount.currency,
			orderCurrency: order.currency,
		});
		return null;
	}
	const refundId = randomId();
	const refund: Refund = {
		id: refundId,
		orderId: order.id,
		amount,
		...(stripeRefund.reason ? { reason: stripeRefund.reason } : {}),
		status:
			stripeRefund.status === "succeeded"
				? "succeeded"
				: stripeRefund.status === "failed"
					? "failed"
					: "pending",
		stripeRefundId: stripeRefund.id,
		// DashCommerce tags its own Stripe refunds with the request id, so a
		// retry of a refund whose answer was lost finds this row.
		...(stripeRefund.metadata?.refundRequestId
			? { refundRequestId: stripeRefund.metadata.refundRequestId }
			: {}),
		restocked: false,
		orderStatusBefore: order.status,
		createdAt: new Date().toISOString(),
	};
	await refundsStore(ctx).put(refundId, refund);
	if (refund.status === "failed") return refund;

	const newRefundedTotal = add(order.refundedTotal, amount);
	const paymentStatus = derivePaymentStatus(order.paidTotal.amount, newRefundedTotal.amount);
	const status = deriveOrderStatusFromRefunds(
		order.status,
		order.paidTotal.amount,
		newRefundedTotal.amount,
	);
	const updatedOrder: Order = {
		...order,
		refundedTotal: newRefundedTotal,
		paymentStatus,
		status,
		updatedAt: new Date().toISOString(),
	};
	await ordersStore(ctx).put(order.id, updatedOrder);

	await sendRefundReceipt(ctx, order, refund);
	await emitOrderRefunded(ctx, updatedOrder, refund.id, {
		amount: refund.amount,
		stripeRefundId: refund.stripeRefundId,
	});
	return refund;
}

/**
 * Count a lost dispute like a refund: the provider has given the money back
 * to the customer. Stored as a succeeded refund row keyed
 * `dispute:<providerId>:<providerDisputeId>`, so the unique index on
 * `stripeRefundId` stops it counting twice and it shows with the order's
 * refunds. Capped at what is still refundable. Emits `order.refunded` for
 * extensions. No customer email: the customer's bank, not the shop,
 * returned the money.
 */
export async function recordLostDispute(
	ctx: PluginContext,
	order: Order,
	dispute: { providerId: string; providerDisputeId: string; amount: Money },
): Promise<Refund | null> {
	const key = `dispute:${dispute.providerId}:${dispute.providerDisputeId}`;
	const existing = await refundsStore(ctx).query({ where: { stripeRefundId: key }, limit: 1 });
	if (existing.items[0]) return null;

	// The order's totals are written first, recording the amount counted for
	// this dispute in the same write. A retry after a failure before the
	// refund row is written then adds the row without counting it again.
	const counted = countedDisputeRefunds(order);
	const already = counted[key];
	let amount: Money;
	let statusBefore: Order["status"];
	if (already) {
		amount = money(order.currency, already.amount);
		statusBefore = already.statusBefore;
	} else {
		if (dispute.amount.currency !== order.currency) {
			ctx.log.error("Lost dispute currency differs from the order; not counted", {
				orderId: order.id,
				providerDisputeId: dispute.providerDisputeId,
				disputeCurrency: dispute.amount.currency,
				orderCurrency: order.currency,
			});
			return null;
		}
		const remaining = Math.max(0, order.paidTotal.amount - order.refundedTotal.amount);
		amount = money(order.currency, Math.min(dispute.amount.amount, remaining));
		statusBefore = order.status;
		const newRefundedTotal = add(order.refundedTotal, amount);
		await ordersStore(ctx).put(order.id, {
			...order,
			refundedTotal: newRefundedTotal,
			paymentStatus: derivePaymentStatus(order.paidTotal.amount, newRefundedTotal.amount),
			status: deriveOrderStatusFromRefunds(
				order.status,
				order.paidTotal.amount,
				newRefundedTotal.amount,
			),
			metadata: {
				...order.metadata,
				countedDisputeRefunds: {
					...counted,
					[key]: { amount: amount.amount, statusBefore },
				},
			},
			updatedAt: new Date().toISOString(),
		});
	}

	const refund: Refund = {
		id: randomId(),
		orderId: order.id,
		amount,
		reason: "Dispute lost",
		status: "succeeded",
		stripeRefundId: key,
		restocked: false,
		orderStatusBefore: statusBefore,
		createdAt: new Date().toISOString(),
	};
	await refundsStore(ctx).put(refund.id, refund);
	// A succeeded refund row, so extensions hear of it like any other refund.
	await emitOrderRefunded(ctx, (await loadOrder(ctx, order.id)) ?? order, refund.id, {
		amount: refund.amount,
		providerDisputeId: dispute.providerDisputeId,
	});
	return refund;
}

interface CountedDisputeRefund {
	amount: number;
	statusBefore: Order["status"];
}

/** Amounts counted for lost disputes, by refund key, as written with the order's totals. */
function countedDisputeRefunds(order: Order): Record<string, CountedDisputeRefund> {
	const raw = order.metadata?.countedDisputeRefunds;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	return Object.fromEntries(
		Object.entries(raw as Record<string, unknown>).filter(
			(entry): entry is [string, CountedDisputeRefund] => {
				const value = entry[1] as Partial<CountedDisputeRefund> | null;
				return (
					!!value && typeof value.amount === "number" && typeof value.statusBefore === "string"
				);
			},
		),
	);
}

/**
 * Undo `recordLostDispute` when a lost dispute later turns won: the refund
 * row stays, marked failed so it no longer counts, and the order's refunded
 * total and statuses are worked out again (as for a refund the provider
 * failed). Returns false when there was nothing counted to undo.
 */
export async function reverseLostDispute(
	ctx: PluginContext,
	order: Order,
	dispute: { providerId: string; providerDisputeId: string },
): Promise<boolean> {
	const key = `dispute:${dispute.providerId}:${dispute.providerDisputeId}`;
	const row = (await refundsStore(ctx).query({ where: { stripeRefundId: key }, limit: 1 }))
		.items[0];
	if (!row) return false;
	const refund = { ...(row.data as Refund), id: row.id };
	// The order records which dispute refunds it has stopped counting, in the
	// same write as its new totals. A retry after a failure between the two
	// writes below then neither skips nor repeats the subtraction.
	const reversed = reversedDisputeKeys(order);
	if (!reversed.includes(key)) {
		if (refund.status !== "succeeded") return false;
		await reverseFailedRefund(
			ctx,
			{ ...order, metadata: { ...order.metadata, reversedDisputeRefunds: [...reversed, key] } },
			refund,
		);
	}
	if (refund.status === "succeeded") {
		await refundsStore(ctx).put(refund.id, {
			...refund,
			status: "failed",
			reason: "Dispute lost, then won: no longer counted",
		});
	}
	return true;
}

function reversedDisputeKeys(order: Order): string[] {
	const keys = order.metadata?.reversedDisputeRefunds;
	return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string") : [];
}

export type ProviderRefundUpdateOutcome = "updated" | "unchanged" | "unknown" | "other-provider";

/**
 * Apply a provider's report that one of its refunds changed status.
 * Matches the stored refund by the provider's refund id, and only when its
 * order was paid through that provider. A settled refund (succeeded or
 * failed) never moves again.
 *
 * A refund that fails no longer counts: see `reverseFailedRefund`. It stays
 * on the order, marked failed, and is logged as an error.
 */
export async function applyProviderRefundUpdate(
	ctx: PluginContext,
	update: { providerId: string; providerRefundId: string; status: Refund["status"] },
): Promise<ProviderRefundUpdateOutcome> {
	const found = await refundsStore(ctx).query({
		where: { stripeRefundId: update.providerRefundId },
		limit: 1,
	});
	const row = found.items[0];
	if (!row) {
		ctx.log.warn("Provider reported an unknown refund", {
			providerId: update.providerId,
			providerRefundId: update.providerRefundId,
		});
		return "unknown";
	}
	const refund = { ...(row.data as Refund), id: row.id };
	const order = await loadOrder(ctx, refund.orderId);
	if ((order?.providerId ?? "stripe") !== update.providerId) {
		ctx.log.warn("Refund update from a provider that did not take the payment", {
			providerId: update.providerId,
			providerRefundId: update.providerRefundId,
			orderId: refund.orderId,
		});
		return "other-provider";
	}
	if (refund.status !== "pending" || update.status === "pending") return "unchanged";

	await refundsStore(ctx).put(refund.id, { ...refund, status: update.status });
	if (update.status === "failed" && order) {
		await reverseFailedRefund(ctx, order, refund);
		ctx.log.error("Refund failed at the payment provider; reversed on the order", {
			providerId: update.providerId,
			providerRefundId: update.providerRefundId,
			refundId: refund.id,
			orderId: refund.orderId,
		});
	}
	return "updated";
}

const REFUND_STATUSES: ReadonlySet<OrderStatus> = new Set(["refunded", "partially-refunded"]);

/**
 * Undo what a refund did to its order when the provider later fails it:
 * take its amount back off the refunded total, derive the payment and order
 * status again, and take back stock the refund put back. With no refund
 * left counting, the order returns to the status its first refund recorded.
 * Stock already sold again is not taken back; that is logged instead.
 */
async function reverseFailedRefund(
	ctx: PluginContext,
	order: Order,
	refund: Refund,
): Promise<void> {
	const refunded = Math.max(0, order.refundedTotal.amount - refund.amount.amount);
	let status: OrderStatus = deriveOrderStatusFromRefunds(
		order.status,
		order.paidTotal.amount,
		refunded,
	);
	if (refunded === 0 && REFUND_STATUSES.has(order.status)) {
		status = (await statusBeforeFirstRefund(ctx, order.id)) ?? "processing";
	}
	await ordersStore(ctx).put(order.id, {
		...order,
		refundedTotal: money(order.refundedTotal.currency, refunded),
		paymentStatus: derivePaymentStatus(order.paidTotal.amount, refunded),
		status,
		updatedAt: new Date().toISOString(),
	});

	if (!refund.restocked) return;
	await reverseRestockForRefund(ctx, order.id, refund.id);
}

/** The order status recorded by the order's earliest refund, if any. */
async function statusBeforeFirstRefund(
	ctx: PluginContext,
	orderId: string,
): Promise<OrderStatus | undefined> {
	const { items } = await refundsStore(ctx).query({ where: { orderId }, limit: 200 });
	const earliest = items
		.map((row) => row.data as Refund)
		.filter((r) => r.orderStatusBefore && !REFUND_STATUSES.has(r.orderStatusBefore))
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
	return earliest?.orderStatusBefore;
}
