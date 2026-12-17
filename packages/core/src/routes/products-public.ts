/**
 * Public product routes.
 *
 *   GET /products/variants?productId=…  — active variants for a product
 *
 * Storefront product pages (and the AddToCart island, as a fallback) use
 * this to render the size/colour picker. Inactive variants stay off the
 * wire. Ids ride as query strings because emdash's plugin route registry
 * is exact-match.
 */

import type { MediaAccess, PluginContext, RouteContext } from "emdash";
import { listVariantsForProduct } from "../products/variants";
import type { ProductVariant } from "../types";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

/**
 * What the public variants list is allowed to return. Prices, stock and
 * option attributes are needed to pick and price a variant; timestamps
 * and inactive rows stay off the wire.
 */
export interface PublicVariant {
	id: string;
	sku: string;
	prices: ProductVariant["prices"];
	stockQuantity: number | null;
	weightGrams: number | null;
	attributes: Record<string, string>;
	imageMediaId?: string;
	imageUrl?: string;
	isActive: true;
}

/** The id of a published product, by id or slug; null for a draft or an unknown one. */
async function resolveProductId(ctx: PluginContext, idOrSlug: string): Promise<string | null> {
	const content = ctx.content;
	if (!content) return null;
	const record =
		(await content.get("products", idOrSlug)) ??
		(await content.list("products", { limit: 200 })).items.find(
			(row) => row.slug === idOrSlug || row.id === idOrSlug,
		);
	return record?.status === "published" ? record.id : null;
}

async function resolveImageUrl(
	ctx: PluginContext,
	variant: ProductVariant,
): Promise<string | undefined> {
	if (variant.imageUrl) return variant.imageUrl;
	if (!variant.imageMediaId) return undefined;
	const media = ctx.media as MediaAccess | undefined;
	if (!media) return undefined;
	try {
		const item = await media.get(variant.imageMediaId);
		return item?.url ?? undefined;
	} catch (err) {
		ctx.log.warn("Failed to resolve variant image URL", {
			variantId: variant.id,
			mediaId: variant.imageMediaId,
			error: err instanceof Error ? err.message : String(err),
		});
		return undefined;
	}
}

export async function toPublicVariant(
	ctx: PluginContext,
	variant: ProductVariant,
): Promise<PublicVariant> {
	const imageUrl = await resolveImageUrl(ctx, variant);
	const out: PublicVariant = {
		id: variant.id,
		sku: variant.sku,
		prices: variant.prices,
		stockQuantity: variant.stockQuantity,
		weightGrams: variant.weightGrams,
		attributes: variant.attributes,
		isActive: true,
	};
	if (variant.imageMediaId) out.imageMediaId = variant.imageMediaId;
	if (imageUrl) out.imageUrl = imageUrl;
	return out;
}

async function handleVariantList(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const url = new URL(routeCtx.request.url);
	const productIdParam = url.searchParams.get("productId");
	if (!productIdParam) return json({ error: "productId required" }, 400);

	const productId = await resolveProductId(ctx, productIdParam);
	if (!productId) return json({ error: "Product not found" }, 404);
	const limit = Math.min(200, Number.parseInt(url.searchParams.get("limit") ?? "100", 10) || 100);
	const cursorParam = url.searchParams.get("cursor");
	const listed = await listVariantsForProduct(ctx, productId, {
		activeOnly: true,
		limit,
		...(cursorParam ? { cursor: cursorParam } : {}),
	});
	const items = await Promise.all(listed.items.map((v) => toPublicVariant(ctx, v)));
	return json({
		productId,
		items,
		cursor: listed.cursor,
		hasMore: listed.hasMore,
	});
}

export const productsPublicRoutes = {
	"products/variants": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			return handleVariantList(ctx, routeCtx);
		},
	},
};
