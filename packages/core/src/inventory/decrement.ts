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
import { normalizeProductFields } from "../products/normalize";
import { getVariant } from "../products/variants";
import type { InventoryLedgerReason, OrderItem, ProductFields } from "../types";
import { putLedgerEntry, listLedgerForOrder } from "./ledger";
import {
	adjustLiveStock,
	isTrackedProduct,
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
): Promise<DecrementResult> {
	const qty = orderItem.quantity;
	if (qty <= 0) return { newStock: null, belowThreshold: false };

	if (orderItem.orderId) {
		const existing = (await listLedgerForOrder(ctx, orderItem.orderId)).find(
			(entry) => sameSku(entry, orderItem) && entry.reason === reason && entry.delta === -qty,
		);
		if (existing) {
			return { newStock: existing.newStockLevel, belowThreshold: false };
		}
	}

	if (orderItem.variantId) {
		const variant = await getVariant(ctx, orderItem.variantId);
		if (!variant) {
			throw new Error(`Variant ${orderItem.variantId} not found`);
		}
		if (variant.stockQuantity === null) {
			return { newStock: null, belowThreshold: false };
		}
		const result = await adjustLiveStock(ctx, {
			productId: orderItem.productId,
			variantId: orderItem.variantId,
			baseline: variant.stockQuantity,
			delta: -qty,
		});
		await putLedgerEntry(ctx, {
			productId: orderItem.productId,
			variantId: orderItem.variantId,
			delta: -qty,
			newStockLevel: result.onHand,
			reason,
			orderId: orderItem.orderId,
		});
		return { newStock: result.onHand, belowThreshold: false };
	}

	const product = await loadProductData(ctx, orderItem.productId);
	if (!product || !isTrackedProduct(product) || product.stockQuantity === null) {
		return { newStock: null, belowThreshold: false };
	}
	const result = await adjustLiveStock(ctx, {
		productId: orderItem.productId,
		baseline: product.stockQuantity,
		delta: -qty,
		lowStockThreshold: product.lowStockThreshold,
		previousBelowThresholdAt: product.belowThresholdAt,
	});
	await putLedgerEntry(ctx, {
		productId: orderItem.productId,
		delta: -qty,
		newStockLevel: result.onHand,
		reason,
		orderId: orderItem.orderId,
	});
	return { newStock: result.onHand, belowThreshold: result.belowThreshold };
}
