/**
 * Stock restoration on refund / order cancel.
 *
 * Symmetric to `inventory/decrement.ts`. Restores only units this order
 * actually debited (net ledger for the sku), so a cancel or refund of an
 * order that never took stock does not inflate on-hand.
 */

import type { PluginContext } from "emdash";
import type { InventoryLedgerReason, OrderItem } from "../types";
import { listLedgerForOrder, putLedgerEntry } from "./ledger";
import { adjustLiveStock, loadTrackedBaseline, OversoldError } from "./stock";

export interface RestoreInput {
	orderItem: OrderItem;
	quantity: number; // how many units to restore (≤ orderItem.quantity)
	reason: Extract<InventoryLedgerReason, "refund" | "order_cancelled" | "restock">;
	refundId?: string;
	note?: string;
}

export interface RestoreResult {
	newStock: number | null;
}

function sameSku(
	entry: { productId: string; variantId?: string },
	item: { productId: string; variantId?: string },
): boolean {
	return (
		entry.productId === item.productId &&
		(entry.variantId ?? undefined) === (item.variantId ?? undefined)
	);
}

/** Units this order still has out for the sku (debited minus already restored). */
export function outstandingDebit(
	entries: Array<{ productId: string; variantId?: string; delta: number }>,
	item: OrderItem,
): number {
	let net = 0;
	for (const entry of entries) {
		if (sameSku(entry, item)) net += entry.delta;
	}
	return Math.max(0, -net);
}

export async function restoreForOrderItem(
	ctx: PluginContext,
	input: RestoreInput,
): Promise<RestoreResult> {
	const { orderItem, quantity, reason, refundId, note } = input;
	if (quantity <= 0) return { newStock: null };

	const ledger = orderItem.orderId ? await listLedgerForOrder(ctx, orderItem.orderId) : [];
	if (refundId) {
		const already = ledger.find(
			(entry) =>
				sameSku(entry, orderItem) &&
				entry.reason === reason &&
				entry.refundId === refundId &&
				entry.delta === quantity,
		);
		if (already) return { newStock: already.newStockLevel };
	}

	const qty = Math.min(quantity, outstandingDebit(ledger, orderItem));
	if (qty <= 0) {
		return { newStock: null };
	}

	const tracked = await loadTrackedBaseline(ctx, orderItem.productId, orderItem.variantId);
	if (!tracked) return { newStock: null };
	const result = await adjustLiveStock(ctx, {
		productId: orderItem.productId,
		...(orderItem.variantId ? { variantId: orderItem.variantId } : {}),
		baseline: tracked.baseline,
		...(tracked.baselineAt ? { baselineAt: tracked.baselineAt } : {}),
		delta: qty,
		...(tracked.lowStockThreshold !== undefined
			? { lowStockThreshold: tracked.lowStockThreshold }
			: {}),
		...(tracked.previousBelowThresholdAt !== undefined
			? { previousBelowThresholdAt: tracked.previousBelowThresholdAt }
			: {}),
	});
	await putLedgerEntry(ctx, {
		productId: orderItem.productId,
		...(orderItem.variantId ? { variantId: orderItem.variantId } : {}),
		delta: qty,
		newStockLevel: result.onHand,
		reason,
		orderId: orderItem.orderId,
		...(refundId ? { refundId } : {}),
		...(note ? { note } : {}),
	});
	return { newStock: result.onHand };
}

/** Restore each item, swallowing per-line errors so one failure cannot block the rest. */
export async function restoreOrderItems(
	ctx: PluginContext,
	items: OrderItem[],
	reason: RestoreInput["reason"],
	opts: { refundId?: string; note?: string } = {},
): Promise<void> {
	for (const orderItem of items) {
		if (orderItem.quantity <= 0) continue;
		try {
			await restoreForOrderItem(ctx, {
				orderItem,
				quantity: orderItem.quantity,
				reason,
				...(opts.refundId ? { refundId: opts.refundId } : {}),
				...(opts.note ? { note: opts.note } : {}),
			});
		} catch (err) {
			ctx.log.warn("Stock restore failed", {
				orderId: orderItem.orderId,
				orderItemId: orderItem.id,
				productId: orderItem.productId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
}

/**
 * Take back units a refund put on the ledger. Uses the refund's restock
 * rows, so a full-order restock with no line list still reverses.
 */
export async function reverseRestockForRefund(
	ctx: PluginContext,
	orderId: string,
	refundId: string,
): Promise<void> {
	const ledger = await listLedgerForOrder(ctx, orderId);
	for (const entry of ledger) {
		if (entry.refundId !== refundId || entry.delta <= 0) continue;
		const already = ledger.find(
			(row) =>
				row.refundId === refundId &&
				row.reason === "refund_failed" &&
				sameSku(row, entry) &&
				row.delta === -entry.delta,
		);
		if (already) continue;
		const tracked = await loadTrackedBaseline(ctx, entry.productId, entry.variantId);
		if (!tracked) continue;
		try {
			const result = await adjustLiveStock(ctx, {
				productId: entry.productId,
				...(entry.variantId ? { variantId: entry.variantId } : {}),
				baseline: tracked.baseline,
				...(tracked.baselineAt ? { baselineAt: tracked.baselineAt } : {}),
				delta: -entry.delta,
				...(tracked.lowStockThreshold !== undefined
					? { lowStockThreshold: tracked.lowStockThreshold }
					: {}),
			});
			await putLedgerEntry(ctx, {
				productId: entry.productId,
				...(entry.variantId ? { variantId: entry.variantId } : {}),
				delta: -entry.delta,
				newStockLevel: result.onHand,
				reason: "refund_failed",
				orderId,
				refundId,
			});
		} catch (err) {
			ctx.log.warn("Stock put back by a failed refund was not taken back", {
				refundId,
				productId: entry.productId,
				variantId: entry.variantId,
				reason: err instanceof OversoldError ? "already sold again" : String(err),
			});
		}
	}
}
