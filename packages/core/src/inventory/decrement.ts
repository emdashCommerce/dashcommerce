/**
 * Stock decrement on order-paid.
 *
 * Live on-hand lives in `stock_levels` (see `inventory/stock.ts`). Product
 * content is the merchant-set baseline; we do not call `content.update`,
 * which EmDash 1.6 stages as a draft on revisioned collections.
 *
 * Variant stock used to be a read-then-write on `product_variants`. It
 * now uses the same compare-and-set row, keyed by variant id, so two
 * concurrent sales cannot overwrite each other.
 */

import type { PluginContext } from "emdash";
import { getVariant } from "../products/variants";
import type { InventoryLedgerReason, OrderItem } from "../types";
import { putLedgerEntry, listLedgerForOrder } from "./ledger";
import {
	adjustLiveStock,
	loadTrackedBaseline,
	OversoldError,
} from "./stock";

export { OversoldError };

export interface DecrementResult {
	/** `null` when stock is not tracked for this product/variant. */
	newStock: number | null;
	belowThreshold: boolean;
	/**
	 * `true` when the decrement was skipped because it would have driven
	 * stock below zero AND backorders were not configured. Callers
	 * should treat this as a hard error (order should not be fulfilled)
	 * and escalate — the cart-soft-lock + checkout stock check normally
	 * prevents this from ever firing, so if it does there's either a
	 * concurrent-webhook race (rare: Stripe retries for the same PI
	 * dedupe upstream) or a manual stock adjustment during flight.
	 */
	overSold?: true;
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

/**
 * Decrement stock for an order item.
 *
 * Guards against oversell: if the current quantity is tracked and the
 * requested decrement would drive it negative, we refuse the write and
 * throw `OversoldError`. A ledger row for this order + sku + reason is
 * treated as already applied, so a retry does not take stock twice.
 */
export async function decrementForOrderItem(
	ctx: PluginContext,
	orderItem: OrderItem,
	reason: InventoryLedgerReason = "order_paid",
	refundId?: string,
): Promise<DecrementResult> {
	const qty = orderItem.quantity;
	if (qty <= 0) return { newStock: null, belowThreshold: false };

	if (orderItem.orderId) {
		const existing = (await listLedgerForOrder(ctx, orderItem.orderId)).find((entry) => {
			if (!sameSku(entry, orderItem) || entry.reason !== reason || entry.delta !== -qty) {
				return false;
			}
			if (refundId) return entry.refundId === refundId;
			return !entry.refundId;
		});
		if (existing) {
			return { newStock: existing.newStockLevel, belowThreshold: false };
		}
	}

	if (orderItem.variantId) {
		const variant = await getVariant(ctx, orderItem.variantId);
		if (!variant) {
			throw new Error(`Variant ${orderItem.variantId} not found`);
		}
	}

	const tracked = await loadTrackedBaseline(ctx, orderItem.productId, orderItem.variantId);
	if (!tracked) {
		return { newStock: null, belowThreshold: false };
	}

	const result = await adjustLiveStock(ctx, {
		productId: orderItem.productId,
		...(orderItem.variantId ? { variantId: orderItem.variantId } : {}),
		baseline: tracked.baseline,
		...(tracked.baselineAt ? { baselineAt: tracked.baselineAt } : {}),
		delta: -qty,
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
		delta: -qty,
		newStockLevel: result.onHand,
		reason,
		orderId: orderItem.orderId,
		...(refundId ? { refundId } : {}),
	});
	return {
		newStock: result.onHand,
		belowThreshold: result.belowThreshold,
	};
}
