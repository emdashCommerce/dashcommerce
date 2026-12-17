/**
 * Product variant CRUD against `ctx.storage.product_variants`.
 *
 * Variants are plugin-storage rather than content-collection rows so they
 * can be queried by productId + sku uniqueness without bloating the
 * emdash content editor.
 */

import type { PluginContext, StorageCollection } from "emdash";
import type { PriceMap, ProductVariant } from "../types";
import { randomId } from "../util/ids";

type VariantStorage = StorageCollection<ProductVariant>;

function variantsStore(ctx: PluginContext): VariantStorage {
	return (ctx.storage as unknown as { product_variants: VariantStorage }).product_variants;
}

export class VariantValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "VariantValidationError";
	}
}

export interface VariantWriteInput {
	productId?: string;
	sku?: string;
	prices?: unknown;
	stockQuantity?: unknown;
	weightGrams?: unknown;
	attributes?: unknown;
	imageMediaId?: unknown;
	imageUrl?: unknown;
	isActive?: unknown;
}

function readIntOrNull(value: unknown, field: string): number | null {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
		throw new VariantValidationError(`${field} must be an integer or empty`);
	}
	return value;
}

function readOptionalString(value: unknown, field: string): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string") {
		throw new VariantValidationError(`${field} must be a string`);
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function parsePrices(raw: unknown): PriceMap {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new VariantValidationError("prices must be an object keyed by currency");
	}
	const out: PriceMap = {};
	for (const [code, entry] of Object.entries(raw as Record<string, unknown>)) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new VariantValidationError(`prices.${code} must be { amount }`);
		}
		const amount = (entry as { amount?: unknown }).amount;
		if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0) {
			throw new VariantValidationError(`prices.${code}.amount must be a non-negative integer`);
		}
		const compareAt = (entry as { compareAtAmount?: unknown }).compareAtAmount;
		out[code.toUpperCase()] = {
			amount,
			...(typeof compareAt === "number" && Number.isInteger(compareAt)
				? { compareAtAmount: compareAt }
				: {}),
		};
	}
	return out;
}

function parseAttributes(raw: unknown): Record<string, string> {
	if (raw === undefined || raw === null) return {};
	if (typeof raw !== "object" || Array.isArray(raw)) {
		throw new VariantValidationError("attributes must be an object of string values");
	}
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		const k = key.trim();
		if (!k) continue;
		if (typeof value !== "string" || value.trim().length === 0) {
			throw new VariantValidationError(`attributes.${key} must be a non-empty string`);
		}
		out[k] = value.trim();
	}
	return out;
}

function parseImageUrl(raw: unknown): string | undefined {
	const url = readOptionalString(raw, "imageUrl");
	if (!url) return undefined;
	if (!/^https?:\/\//i.test(url)) {
		throw new VariantValidationError("imageUrl must be an http(s) URL");
	}
	return url;
}

/**
 * Validate a create/update payload and return the fields that belong on
 * a `ProductVariant` row. Callers still set `id` / timestamps.
 */
export function parseVariantWrite(input: VariantWriteInput): {
	productId: string;
	sku: string;
	prices: PriceMap;
	stockQuantity: number | null;
	weightGrams: number | null;
	attributes: Record<string, string>;
	imageMediaId?: string;
	imageUrl?: string;
	isActive: boolean;
} {
	const productId = typeof input.productId === "string" ? input.productId.trim() : "";
	if (!productId) throw new VariantValidationError("productId required");
	const sku = typeof input.sku === "string" ? input.sku.trim() : "";
	if (!sku) throw new VariantValidationError("sku required");
	const imageMediaId = readOptionalString(input.imageMediaId, "imageMediaId");
	const imageUrl = parseImageUrl(input.imageUrl);
	return {
		productId,
		sku,
		prices: parsePrices(input.prices ?? {}),
		stockQuantity: readIntOrNull(input.stockQuantity, "stockQuantity"),
		weightGrams: readIntOrNull(input.weightGrams, "weightGrams"),
		attributes: parseAttributes(input.attributes),
		...(imageMediaId ? { imageMediaId } : {}),
		...(imageUrl ? { imageUrl } : {}),
		isActive: input.isActive !== false,
	};
}

export async function createVariant(
	ctx: PluginContext,
	input: VariantWriteInput,
): Promise<ProductVariant> {
	const parsed = parseVariantWrite(input);
	const clash = await findVariantBySku(ctx, parsed.sku);
	if (clash) throw new VariantValidationError("sku already in use");
	return putVariant(ctx, {
		id: randomId(),
		...parsed,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	});
}

export async function updateVariant(
	ctx: PluginContext,
	variantId: string,
	input: VariantWriteInput,
): Promise<ProductVariant> {
	const existing = await getVariant(ctx, variantId);
	if (!existing) throw new VariantValidationError("variant not found");
	const parsed = parseVariantWrite({
		productId: input.productId ?? existing.productId,
		sku: input.sku ?? existing.sku,
		prices: input.prices ?? existing.prices,
		stockQuantity: input.stockQuantity === undefined ? existing.stockQuantity : input.stockQuantity,
		weightGrams: input.weightGrams === undefined ? existing.weightGrams : input.weightGrams,
		attributes: input.attributes ?? existing.attributes,
		imageMediaId: input.imageMediaId === undefined ? existing.imageMediaId : input.imageMediaId,
		imageUrl: input.imageUrl === undefined ? existing.imageUrl : input.imageUrl,
		isActive: input.isActive === undefined ? existing.isActive : input.isActive,
	});
	if (parsed.sku !== existing.sku) {
		const clash = await findVariantBySku(ctx, parsed.sku);
		if (clash && clash.id !== variantId) {
			throw new VariantValidationError("sku already in use");
		}
	}
	return putVariant(ctx, {
		id: variantId,
		productId: parsed.productId,
		sku: parsed.sku,
		prices: parsed.prices,
		stockQuantity: parsed.stockQuantity,
		weightGrams: parsed.weightGrams,
		attributes: parsed.attributes,
		isActive: parsed.isActive,
		createdAt: existing.createdAt,
		updatedAt: existing.updatedAt,
		...(parsed.imageMediaId ? { imageMediaId: parsed.imageMediaId } : {}),
		...(parsed.imageUrl ? { imageUrl: parsed.imageUrl } : {}),
	});
}

export async function getVariant(
	ctx: PluginContext,
	variantId: string,
): Promise<ProductVariant | null> {
	const record = await variantsStore(ctx).get(variantId);
	if (!record) return null;
	// storage.get returns the raw row; keep id present for callers.
	return { ...(record as ProductVariant), id: variantId };
}

export async function listVariantsForProduct(
	ctx: PluginContext,
	productId: string,
	options: { activeOnly?: boolean; limit?: number; cursor?: string } = {},
): Promise<{ items: ProductVariant[]; cursor?: string; hasMore: boolean }> {
	const where: Record<string, string | boolean> = { productId };
	if (options.activeOnly) where.isActive = true;
	const result = await variantsStore(ctx).query({
		where,
		limit: options.limit ?? 100,
		cursor: options.cursor,
	});
	return {
		items: result.items.map((row) => ({ ...(row.data as ProductVariant), id: row.id })),
		cursor: result.cursor,
		hasMore: result.hasMore,
	};
}

export async function findVariantBySku(
	ctx: PluginContext,
	sku: string,
): Promise<ProductVariant | null> {
	const result = await variantsStore(ctx).query({ where: { sku }, limit: 1 });
	const first = result.items[0];
	if (!first) return null;
	return { ...(first.data as ProductVariant), id: first.id };
}

export async function putVariant(
	ctx: PluginContext,
	variant: ProductVariant,
): Promise<ProductVariant> {
	const now = new Date().toISOString();
	const toStore: ProductVariant = {
		...variant,
		updatedAt: now,
		createdAt: variant.createdAt ?? now,
	};
	await variantsStore(ctx).put(variant.id, toStore);
	return toStore;
}

export async function deleteVariant(ctx: PluginContext, variantId: string): Promise<boolean> {
	return variantsStore(ctx).delete(variantId);
}

/**
 * Decrement a variant's stock by `delta`. Returns the new stock level, or
 * `null` if the variant is not tracking stock (`stockQuantity === null`).
 * Idempotency must be handled by the caller (e.g. ledger write + unique
 * index on orderId+variantId combination).
 */
export async function adjustVariantStock(
	ctx: PluginContext,
	variantId: string,
	delta: number,
): Promise<number | null> {
	const variant = await getVariant(ctx, variantId);
	if (!variant) throw new Error(`Variant ${variantId} not found`);
	if (variant.stockQuantity === null) return null;
	const next = variant.stockQuantity + delta;
	await putVariant(ctx, { ...variant, stockQuantity: next });
	return next;
}
