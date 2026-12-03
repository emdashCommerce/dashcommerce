/**
 * Live stock in plugin storage.
 *
 * Product content on EmDash 1.6 is revisioned. Plugin `content.update`
 * goes through `updateDraftAware`, which stages a draft and leaves the
 * live row alone. `content.get` then keeps returning the published
 * number, so a sale that writes `stock_quantity` never lowers what
 * checkout reads. `content.publish` needs `_rev` and would also publish
 * any merchant draft on that product. EmDash 0.37 and 1.1-1.5 expose
 * the same `content.update` shape and no live-field write.
 *
 * DashCommerce therefore owns on-hand quantity in `stock_levels`. The
 * published `stock_quantity` (or variant `stockQuantity`) is the
 * merchant-set baseline. A row is created on first movement; a later
 * published edit of that content field resets the row. Writes use
 * `updateIf` / `compareAndSet` when the host provides them, and fall
 * back to `put` on EmDash 0.37.
 */

import type { PluginContext, StorageCollection } from "emdash";
import type { ProductFields, StockLevel } from "../types";

export class OversoldError extends Error {
	constructor(
		public readonly productId: string,
		public readonly variantId: string | undefined,
		public readonly requested: number,
		public readonly available: number,
	) {
		super(
			`Oversold: product ${productId}${variantId ? ` variant ${variantId}` : ""} requested ${requested} but only ${available} available`,
		);
		this.name = "OversoldError";
	}
}

type StockStore = StorageCollection<StockLevel> & {
	getMany?(ids: string[]): Promise<Map<string, StockLevel>>;
	getVersioned?(id: string): Promise<{ value: StockLevel; revision: string } | null>;
	compareAndSet?(
		id: string,
		expectedRevision: string | null,
		data: StockLevel,
	): Promise<{ applied: boolean; revision?: string }>;
	updateIf?(
		id: string,
		args: {
			where: Record<string, unknown>;
			set?: Partial<StockLevel>;
			delta?: { onHand?: { inc: number } | { dec: number } };
		},
	): Promise<{ applied: true; data: StockLevel } | { applied: false }>;
};

const WRITE_ATTEMPTS = 8;

export function stockLevelId(productId: string, variantId?: string): string {
	return variantId ? `v:${variantId}` : `p:${productId}`;
}

export function nextRev(row: StockLevel | null | undefined): number {
	return (row?.rev ?? 0) + 1;
}

function store(ctx: PluginContext): StockStore | null {
	const collections = ctx.storage as unknown as { stock_levels?: StockStore };
	return collections.stock_levels ?? null;
}

export function isTrackedProduct(fields: ProductFields): boolean {
	return fields.manageStock === true && fields.stockQuantity !== null;
}

/**
 * Available units from a content baseline plus an optional live row.
 * Null when the product/variant is not tracking stock.
 */
export function availableOnHand(
	contentQuantity: number | null,
	row: StockLevel | null | undefined,
): number | null {
	if (contentQuantity === null) return null;
	return row && row.baseline === contentQuantity ? row.onHand : contentQuantity;
}

export async function getStockLevel(
	ctx: PluginContext,
	productId: string,
	variantId?: string,
): Promise<StockLevel | null> {
	const levels = store(ctx);
	if (!levels) return null;
	return (await levels.get(stockLevelId(productId, variantId))) ?? null;
}

export async function getStockLevels(
	ctx: PluginContext,
	ids: string[],
): Promise<Map<string, StockLevel>> {
	const levels = store(ctx);
	const out = new Map<string, StockLevel>();
	if (!levels || ids.length === 0) return out;
	if (typeof levels.getMany === "function") {
		const rows = await levels.getMany(ids);
		for (const [id, row] of rows) out.set(id, row);
		return out;
	}
	const found = await Promise.all(ids.map(async (id) => [id, await levels.get(id)] as const));
	for (const [id, row] of found) {
		if (row) out.set(id, row);
	}
	return out;
}

export async function readLiveOnHand(
	ctx: PluginContext,
	productId: string,
	opts: { variantId?: string; contentQuantity: number | null },
): Promise<number | null> {
	if (opts.contentQuantity === null) return null;
	const row = await getStockLevel(ctx, productId, opts.variantId);
	return availableOnHand(opts.contentQuantity, row);
}

export interface AdjustStockInput {
	productId: string;
	variantId?: string;
	/** Published content quantity used as the baseline. */
	baseline: number;
	delta: number;
	lowStockThreshold?: number | null;
	previousBelowThresholdAt?: string | null;
}

export interface AdjustStockResult {
	onHand: number;
	belowThreshold: boolean;
	belowThresholdAt: string | null;
}

/**
 * Apply `delta` to live on-hand (negative = sale). Throws `OversoldError`
 * when a negative delta would drive stock below zero. Concurrent writers
 * retry; a lost race on a host without compare-and-set falls back to `put`.
 */
export async function adjustLiveStock(
	ctx: PluginContext,
	input: AdjustStockInput,
): Promise<AdjustStockResult> {
	const levels = store(ctx);
	if (!levels) {
		throw new Error("stock_levels storage is not available");
	}
	const id = stockLevelId(input.productId, input.variantId);
	let lastError: unknown;
	for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
		try {
			const result = await attemptAdjust(levels, id, input);
			if (result) return result;
		} catch (err) {
			if (err instanceof OversoldError) throw err;
			lastError = err;
		}
	}
	throw lastError instanceof Error
		? lastError
		: new Error(
				`Stock write did not land after ${WRITE_ATTEMPTS} attempts for ${id}`,
			);
}

async function attemptAdjust(
	levels: StockStore,
	id: string,
	input: AdjustStockInput,
): Promise<AdjustStockResult | null> {
	const row = (await levels.get(id)) ?? null;
	const start =
		row && row.baseline === input.baseline ? row.onHand : input.baseline;
	if (input.delta < 0 && start + input.delta < 0) {
		throw new OversoldError(
			input.productId,
			input.variantId,
			-input.delta,
			start,
		);
	}
	const onHand = start + input.delta;
	const now = new Date().toISOString();
	let belowThresholdAt: string | null =
		row && row.baseline === input.baseline ? (row.belowThresholdAt ?? null) : null;
	if (input.previousBelowThresholdAt !== undefined && belowThresholdAt === null) {
		belowThresholdAt = input.previousBelowThresholdAt;
	}
	let belowThreshold = false;
	const threshold = input.lowStockThreshold;
	if (threshold != null) {
		if (onHand < threshold && belowThresholdAt === null) {
			belowThresholdAt = now;
			belowThreshold = true;
		} else if (onHand >= threshold && belowThresholdAt !== null) {
			belowThresholdAt = null;
		}
	}
	const next: StockLevel = {
		productId: input.productId,
		...(input.variantId ? { variantId: input.variantId } : {}),
		onHand,
		baseline: input.baseline,
		belowThresholdAt,
		rev: nextRev(row),
		updatedAt: now,
	};

	if (!row) {
		if (typeof levels.compareAndSet === "function") {
			const res = await levels.compareAndSet(id, null, next);
			return res.applied ? { onHand, belowThreshold, belowThresholdAt } : null;
		}
		await levels.put(id, next);
		return { onHand, belowThreshold, belowThresholdAt };
	}

	if (typeof levels.updateIf === "function") {
		const where =
			typeof row.rev === "number" ? { rev: row.rev } : { updatedAt: row.updatedAt };
		const res = await levels.updateIf(id, { where, set: next });
		return res.applied ? { onHand, belowThreshold, belowThresholdAt } : null;
	}

	if (typeof levels.getVersioned === "function" && typeof levels.compareAndSet === "function") {
		const snap = await levels.getVersioned(id);
		if (!snap) return null;
		if (snap.value.onHand !== row.onHand || snap.value.baseline !== row.baseline) {
			return null;
		}
		const res = await levels.compareAndSet(id, snap.revision, next);
		return res.applied ? { onHand, belowThreshold, belowThresholdAt } : null;
	}

	await levels.put(id, next);
	return { onHand, belowThreshold, belowThresholdAt };
}
