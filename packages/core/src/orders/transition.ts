/**
 * Merchant (and extension) order status changes.
 *
 * Shared by `admin/orders/status` and `extension/orders/fulfill` so
 * fulfilment still issues the review-request email and cancel still
 * restores stock.
 */

import type { PluginContext } from "emdash";
import { issueGrantsForOrder, listGrantsForOrder } from "../downloads/grant";
import { sendReviewRequest } from "../emails";
import { OversoldError, decrementForOrderItem } from "../inventory/decrement";
import { restoreOrderItems } from "../inventory/restore";
import type { Order, OrderItem, OrderStatus, OrderTracking } from "../types";
import { loadOrderItems, ordersStore } from "./create";
import { emitOrderPaid } from "./integration-events";
import { PAY_ON_DELIVERY, isDueOnDelivery } from "./pay-on-delivery";
import { InvalidOrderTransitionError, assertTransition } from "./status";

export class OrderNotFoundError extends Error {
	constructor(orderId: string) {
		super(`Order ${orderId} not found`);
		this.name = "OrderNotFoundError";
	}
}

export class OrderStockHoldError extends Error {
	readonly code: "oversold" | "uncertain";
	constructor(code: "oversold" | "uncertain") {
		super(
			code === "oversold"
				? "Stock is still insufficient. Replenish and try again."
				: "Could not debit remaining stock. Leave the order on hold.",
		);
		this.name = "OrderStockHoldError";
		this.code = code;
	}
}

function mergeTracking(
	existing: OrderTracking | undefined,
	incoming: OrderTracking | undefined,
	completedNow: boolean,
): OrderTracking | undefined {
	if (!incoming && !existing) return existing;
	const merged: OrderTracking = { ...(existing ?? {}), ...(incoming ?? {}) };
	if (completedNow && !merged.shippedAt) {
		merged.shippedAt = new Date().toISOString();
	}
	return Object.keys(merged).length > 0 ? merged : existing;
}

/**
 * Apply a legal status transition. Throws OrderNotFoundError,
 * InvalidOrderTransitionError, or OrderStockHoldError.
 */
export async function applyOrderStatusChange(
	ctx: PluginContext,
	orderId: string,
	nextStatus: OrderStatus,
	options: { tracking?: OrderTracking } = {},
): Promise<{ order: Order; previous: Order }> {
	const previous = await ordersStore(ctx).get(orderId);
	if (!previous) throw new OrderNotFoundError(orderId);
	const current: Order = { ...(previous as Order), id: orderId };
	assertTransition(current.status, nextStatus);

	let working = current;
	if (
		current.status === "on-hold" &&
		nextStatus === "processing" &&
		current.metadata?.stockOversold
	) {
		const items = await loadOrderItems(ctx, orderId);
		let blocked: "oversold" | "uncertain" | null = null;
		for (const item of items) {
			try {
				await decrementForOrderItem(ctx, item);
			} catch (err) {
				blocked = err instanceof OversoldError ? "oversold" : "uncertain";
				ctx.log.warn("Staff retry could not debit remaining stock", {
					orderId,
					orderItemId: item.id,
					productId: item.productId,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
		if (blocked === "oversold") throw new OrderStockHoldError("oversold");
		if (blocked === "uncertain") throw new OrderStockHoldError("uncertain");
		const { stockOversold: _oversold, ...metadata } = current.metadata ?? {};
		working = { ...current, metadata };
		try {
			await issueGrantsForOrder(ctx, { ...working, status: "processing" }, items);
		} catch (err) {
			ctx.log.warn("Download grant issuance failed on stock-hold retry", {
				orderId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	} else if (current.status === "on-hold" && nextStatus === "processing" && current.paidAt) {
		// Payment and duplicate holds withheld the download links. Issue them
		// on release, unless the order already has some (held by hand after
		// they went out).
		try {
			if ((await listGrantsForOrder(ctx, orderId)).length === 0) {
				const items = await loadOrderItems(ctx, orderId);
				await issueGrantsForOrder(ctx, { ...working, status: "processing" }, items);
			}
		} catch (err) {
			ctx.log.warn("Download grant issuance failed on hold release", {
				orderId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	const now = new Date().toISOString();
	const completing = working.status !== "completed" && nextStatus === "completed";
	const tracking = mergeTracking(working.tracking, options.tracking, completing);
	// Handed over, so whoever did it has the money.
	const collected = nextStatus === "completed" && isDueOnDelivery(working);
	const updated: Order = {
		...working,
		status: nextStatus,
		updatedAt: now,
		...(nextStatus === "completed" ? { completedAt: now } : {}),
		...(collected ? { paidAt: now, paymentStatus: "paid", paidTotal: working.total } : {}),
		...(nextStatus === "cancelled" ? { cancelledAt: now } : {}),
		...(tracking ? { tracking } : {}),
	};
	await ordersStore(ctx).put(orderId, updated);
	if (collected) await emitOrderPaid(ctx, updated);

	// Stock was taken for these: when paid, or when placed to be paid on delivery.
	const tookStock =
		current.providerId === PAY_ON_DELIVERY ||
		Boolean(current.paidAt) ||
		current.paymentStatus === "paid" ||
		current.paymentStatus === "partially-refunded";
	if (working.status !== "cancelled" && nextStatus === "cancelled" && tookStock) {
		try {
			const items = await loadOrderItems(ctx, orderId);
			await restoreOrderItems(ctx, items, "order_cancelled");
		} catch (err) {
			ctx.log.warn("Stock restore on cancel skipped", {
				orderId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	if (completing) {
		try {
			const items = await loadOrderItems(ctx, orderId);
			await sendReviewRequest(ctx, updated, items, (it: OrderItem) =>
				ctx.url(`/product/${encodeURIComponent(it.productId)}`),
			);
		} catch (err) {
			ctx.log.warn("review-request send skipped", {
				orderId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	return { order: updated, previous: current };
}

export { InvalidOrderTransitionError };
