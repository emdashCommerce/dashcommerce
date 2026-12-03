/**
 * Stock restoration on refund / order cancel.
 *
 * Symmetric to `inventory/decrement.ts`. Restores only units this order
 * actually debited (net ledger for the sku), so a cancel or refund of an
 * order that never took stock does not inflate on-hand.
 */

import type { PluginContext } from "emdash";
import { normalizeProductFields } from "../products/normalize";
import { getVariant } from "../products/variants";
import type { InventoryLedgerReason, OrderItem, ProductFields } from "../types";
import { listLedgerForOrder, putLedgerEntry } from "./ledger";
import { adjustLiveStock, isTrackedProduct } from "./stock";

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

async function loadProductData(
	ctx: PluginContext,
	productId: string,
): Promise<ProductFields | null> {
	if (!ctx.content) return null;
	const record = await ctx.content.get("products", productId);
	if (!record) return null;
	return normalizeProductFields(record.data as Record<string, unknown>);
}

function sameSku(
	entry: { productId: string; variantId?: string },
	item: OrderItem,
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

	if (orderItem.variantId) {
		const variant = await getVariant(ctx, orderItem.variantId);
		if (!variant || variant.stockQuantity === null) return { newStock: null };
		const result = await adjustLiveStock(ctx, {
			productId: orderItem.productId,
			variantId: orderItem.variantId,
			baseline: variant.stockQuantity,
			delta: qty,
		});
		await putLedgerEntry(ctx, {
			productId: orderItem.productId,
			variantId: orderItem.variantId,
			delta: qty,
			newStockLevel: result.onHand,
			reason,
			orderId: orderItem.orderId,
			...(refundId ? { refundId } : {}),
			...(note ? { note } : {}),
		});
		return { newStock: result.onHand };
	}

	const product = await loadProductData(ctx, orderItem.productId);
	if (!product || !isTrackedProduct(product)) return { newStock: null };
	const result = await adjustLiveStock(ctx, {
		productId: orderItem.productId,
		baseline: product.stockQuantity as number,
		delta: qty,
		lowStockThreshold: product.lowStockThreshold,
		previousBelowThresholdAt: product.belowThresholdAt,
	});
	await putLedgerEntry(ctx, {
		productId: orderItem.productId,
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
