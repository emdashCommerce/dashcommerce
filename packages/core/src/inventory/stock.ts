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
import { normalizeProductFields } from "../products/normalize";
import { getVariant } from "../products/variants";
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

function jitterDelayMs(attempt: number): number {
	const base = Math.min(32, 4 * 2 ** attempt);
	return Math.floor(base / 2 + Math.random() * base);
}

async function waitBeforeRetry(attempt: number): Promise<void> {
	if (attempt >= WRITE_ATTEMPTS - 1) return;
	await new Promise((resolve) => setTimeout(resolve, jitterDelayMs(attempt)));
}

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

/** Stamp on an EmDash content record or variant row used to order baselines. */
export function recordStamp(record: unknown): string | undefined {
	if (!record || typeof record !== "object") return undefined;
	const r = record as { updatedAt?: unknown; _rev?: unknown; revision?: unknown };
	if (typeof r.updatedAt === "string" && r.updatedAt.length > 0) return r.updatedAt;
	if (typeof r._rev === "string" && r._rev.length > 0) return r._rev;
	if (typeof r.revision === "string" && r.revision.length > 0) return r.revision;
	return undefined;
}

export interface TrackedBaseline {
	baseline: number;
	baselineAt?: string;
	lowStockThreshold?: number | null;
	previousBelowThresholdAt?: string | null;
}

/** Published quantity plus its content/variant stamp, or null when untracked. */
export async function loadTrackedBaseline(
	ctx: PluginContext,
	productId: string,
	variantId?: string,
): Promise<TrackedBaseline | null> {
	if (variantId) {
		const variant = await getVariant(ctx, variantId);
		if (!variant || variant.stockQuantity === null) return null;
		return {
			baseline: variant.stockQuantity,
			...(variant.updatedAt ? { baselineAt: variant.updatedAt } : {}),
		};
	}
	if (!ctx.content) return null;
	const record = await ctx.content.get("products", productId);
	if (!record) return null;
	const fields = normalizeProductFields(record.data as Record<string, unknown>);
	if (!isTrackedProduct(fields) || fields.stockQuantity === null) return null;
	const stamp = recordStamp(record);
	return {
		baseline: fields.stockQuantity,
		...(stamp ? { baselineAt: stamp } : {}),
		lowStockThreshold: fields.lowStockThreshold,
		previousBelowThresholdAt: fields.belowThresholdAt,
	};
}

/**
 * If a live row still holds an older published quantity, persist a reset
 * so toggling the content number and back cannot revive the old on-hand.
 */
export async function observePublishedQuantity(
	ctx: PluginContext,
	productId: string,
	opts: { variantId?: string; contentQuantity: number; baselineAt?: string },
): Promise<StockLevel | null> {
	const levels = store(ctx);
	if (!levels) return null;
	const id = stockLevelId(productId, opts.variantId);
	for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
		const row = (await levels.get(id)) ?? null;
		if (!row || row.baseline === opts.contentQuantity) return row;
		const now = new Date().toISOString();
		const next: StockLevel = {
			productId,
			...(opts.variantId ? { variantId: opts.variantId } : {}),
			onHand: opts.contentQuantity,
			baseline: opts.contentQuantity,
			baselineAt: opts.baselineAt ?? now,
			belowThresholdAt: null,
			rev: nextRev(row),
			updatedAt: now,
		};
		if (await commitRow(levels, id, row, next)) return next;
		await waitBeforeRetry(attempt);
	}
	return (await levels.get(id)) ?? null;
}

export async function readLiveOnHand(
	ctx: PluginContext,
	productId: string,
	opts: { variantId?: string; contentQuantity: number | null; baselineAt?: string },
): Promise<number | null> {
	if (opts.contentQuantity === null) return null;
	const observed = await observePublishedQuantity(ctx, productId, {
		contentQuantity: opts.contentQuantity,
		...(opts.variantId ? { variantId: opts.variantId } : {}),
		...(opts.baselineAt ? { baselineAt: opts.baselineAt } : {}),
	});
	return availableOnHand(opts.contentQuantity, observed);
}

export interface AdjustStockInput {
	productId: string;
	variantId?: string;
	/** Published content quantity used as the baseline. */
	baseline: number;
	/** Content/variant stamp for this baseline; older stamps cannot overwrite newer ones. */
	baselineAt?: string;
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
		await waitBeforeRetry(attempt);
	}
	throw lastError instanceof Error
		? lastError
		: new Error(
				`Stock write did not land after ${WRITE_ATTEMPTS} attempts for ${id}`,
			);
}

export interface SetLiveOnHandInput {
	productId: string;
	variantId?: string;
	/** Published content quantity this set is bound to. */
	baseline: number;
	baselineAt?: string;
	onHand: number;
	lowStockThreshold?: number | null;
	previousBelowThresholdAt?: string | null;
}

export interface SetLiveOnHandResult extends AdjustStockResult {
	previousOnHand: number;
	delta: number;
}

/**
 * Set live on-hand to an absolute quantity, bound to the current
 * published baseline. Used by the admin restock action so a merchant
 * can put stock back to the same number as the published field
 * (EmDash treats an unchanged document as a no-op, so republishing
 * 10 after selling 3 does not reset the row).
 */
export async function setLiveOnHand(
	ctx: PluginContext,
	input: SetLiveOnHandInput,
): Promise<SetLiveOnHandResult> {
	if (!Number.isInteger(input.onHand) || input.onHand < 0) {
		throw new Error("onHand must be a non-negative integer");
	}
	const levels = store(ctx);
	if (!levels) {
		throw new Error("stock_levels storage is not available");
	}
	const id = stockLevelId(input.productId, input.variantId);
	let lastError: unknown;
	for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
		try {
			const result = await attemptSet(levels, id, input);
			if (result) return result;
		} catch (err) {
			lastError = err;
		}
		await waitBeforeRetry(attempt);
	}
	throw lastError instanceof Error
		? lastError
		: new Error(
				`Stock write did not land after ${WRITE_ATTEMPTS} attempts for ${id}`,
			);
}

function isStaleBaseline(input: AdjustStockInput, row: StockLevel): boolean {
	if (row.baseline === input.baseline) return false;
	const inputAt = input.baselineAt;
	const rowAt = row.baselineAt ?? undefined;
	if (inputAt && rowAt) return inputAt < rowAt;
	if (!inputAt && rowAt) return true;
	return false;
}

async function commitRow(
	levels: StockStore,
	id: string,
	row: StockLevel | null,
	next: StockLevel,
): Promise<boolean> {
	if (!row) {
		if (typeof levels.compareAndSet === "function") {
			const res = await levels.compareAndSet(id, null, next);
			return res.applied;
		}
		await levels.put(id, next);
		return true;
	}

	if (typeof levels.updateIf === "function") {
		const where =
			typeof row.rev === "number" ? { rev: row.rev } : { updatedAt: row.updatedAt };
		const res = await levels.updateIf(id, { where, set: next });
		return res.applied;
	}

	if (typeof levels.getVersioned === "function" && typeof levels.compareAndSet === "function") {
		const snap = await levels.getVersioned(id);
		if (!snap) return false;
		if (snap.value.onHand !== row.onHand || snap.value.baseline !== row.baseline) {
			return false;
		}
		const res = await levels.compareAndSet(id, snap.revision, next);
		return res.applied;
	}

	await levels.put(id, next);
	return true;
}

async function attemptAdjust(
	levels: StockStore,
	id: string,
	input: AdjustStockInput,
): Promise<AdjustStockResult | null> {
	const row = (await levels.get(id)) ?? null;
	const stale = row ? isStaleBaseline(input, row) : false;
	const keepRow = Boolean(row && (row.baseline === input.baseline || stale));
	const start = keepRow && row ? row.onHand : input.baseline;
	const nextBaseline = keepRow && row ? row.baseline : input.baseline;
	const nextBaselineAt = keepRow && row ? (row.baselineAt ?? input.baselineAt) : input.baselineAt;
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
		keepRow && row ? (row.belowThresholdAt ?? null) : null;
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
		baseline: nextBaseline,
		...(nextBaselineAt ? { baselineAt: nextBaselineAt } : {}),
		belowThresholdAt,
		rev: nextRev(row),
		updatedAt: now,
	};

	if (!(await commitRow(levels, id, row, next))) return null;
	return { onHand, belowThreshold, belowThresholdAt };
}

function thresholdState(
	onHand: number,
	threshold: number | null | undefined,
	previous: string | null,
	now: string,
): { belowThreshold: boolean; belowThresholdAt: string | null } {
	let belowThresholdAt = previous;
	let belowThreshold = false;
	if (threshold != null) {
		if (onHand < threshold && belowThresholdAt === null) {
			belowThresholdAt = now;
			belowThreshold = true;
		} else if (onHand >= threshold && belowThresholdAt !== null) {
			belowThresholdAt = null;
		}
	}
	return { belowThreshold, belowThresholdAt };
}

async function attemptSet(
	levels: StockStore,
	id: string,
	input: SetLiveOnHandInput,
): Promise<SetLiveOnHandResult | null> {
	const row = (await levels.get(id)) ?? null;
	const previousOnHand = availableOnHand(input.baseline, row) ?? input.baseline;
	const now = new Date().toISOString();
	const priorBelow =
		row && row.baseline === input.baseline
			? (row.belowThresholdAt ?? null)
			: (input.previousBelowThresholdAt ?? null);
	const { belowThreshold, belowThresholdAt } = thresholdState(
		input.onHand,
		input.lowStockThreshold,
		priorBelow,
		now,
	);
	const next: StockLevel = {
		productId: input.productId,
		...(input.variantId ? { variantId: input.variantId } : {}),
		onHand: input.onHand,
		baseline: input.baseline,
		...(input.baselineAt ? { baselineAt: input.baselineAt } : {}),
		belowThresholdAt,
		rev: nextRev(row),
		updatedAt: now,
	};
	if (!(await commitRow(levels, id, row, next))) return null;
	return {
		onHand: input.onHand,
		previousOnHand,
		delta: input.onHand - previousOnHand,
		belowThreshold,
		belowThresholdAt,
	};
}
