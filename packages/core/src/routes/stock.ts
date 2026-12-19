/**
 * Public live-stock lookup for product cards and add-to-cart.
 *
 *   GET /stock?ids={id,id,...}
 *
 * `ids` are product content ids. Response on-hand is the plugin-owned
 * live count (baseline plus movements), not the published content field.
 * `variants` lists the active variants that track stock; `untrackedVariants`
 * counts the active ones that don't (only when there are any), so a card
 * can tell "all variants sold out" apart from "the tracked ones are".
 * Caps at 50 ids.
 */

import type { PluginContext, RouteContext } from "emdash";
import {
	availableOnHand,
	getStockLevels,
	isTrackedProduct,
	observePublishedQuantity,
	recordStamp,
	stockLevelId,
} from "../inventory/stock";
import { normalizeProductFields } from "../products/normalize";
import { listVariantsForProduct } from "../products/variants";
import type { ProductVariant } from "../types";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

export const stockRoutes = {
	stock: {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const raw = new URL(routeCtx.request.url).searchParams.get("ids") ?? "";
			const ids = raw
				.split(",")
				.map((id) => id.trim())
				.filter(Boolean)
				.slice(0, 50);
			if (ids.length === 0 || !ctx.content) return json({ items: [] });

			const loaded = await Promise.all(
				ids.map(async (id) => {
					const record = await ctx.content!.get("products", id);
					if (!record) return null;
					return {
						id: record.id,
						data: record.data as Record<string, unknown>,
						baselineAt: recordStamp(record),
					};
				}),
			);
			const products: Array<{
				id: string;
				data: Record<string, unknown>;
				baselineAt?: string;
			}> = [];
			for (const p of loaded) {
				if (p) products.push(p);
			}

			const variantsByProduct = new Map<string, ProductVariant[]>();
			const levelIds: string[] = [];
			for (const p of products) {
				const fields = normalizeProductFields(p.data);
				if (isTrackedProduct(fields) && fields.stockQuantity !== null) {
					await observePublishedQuantity(ctx, p.id, {
						contentQuantity: fields.stockQuantity,
						...(p.baselineAt ? { baselineAt: p.baselineAt } : {}),
					});
				}
				levelIds.push(stockLevelId(p.id));
				let listedItems: ProductVariant[] = [];
				try {
					listedItems = (await listVariantsForProduct(ctx, p.id, { activeOnly: true })).items;
				} catch {
					listedItems = [];
				}
				variantsByProduct.set(p.id, listedItems);
				for (const variant of listedItems) {
					if (variant.stockQuantity !== null) {
						await observePublishedQuantity(ctx, p.id, {
							variantId: variant.id,
							contentQuantity: variant.stockQuantity,
							...(variant.updatedAt ? { baselineAt: variant.updatedAt } : {}),
						});
						levelIds.push(stockLevelId(p.id, variant.id));
					}
				}
			}
			const rows = await getStockLevels(ctx, levelIds);

			const items = products.map((p) => {
				const fields = normalizeProductFields(p.data as Record<string, unknown>);
				const tracked = isTrackedProduct(fields);
				const row = rows.get(stockLevelId(p.id));
				const onHand = tracked ? availableOnHand(fields.stockQuantity, row) : null;
				const active = variantsByProduct.get(p.id) ?? [];
				const variants = active
					.filter((v) => v.stockQuantity !== null)
					.map((v) => ({
						variantId: v.id,
						sku: v.sku,
						onHand: availableOnHand(v.stockQuantity, rows.get(stockLevelId(p.id, v.id))),
					}));
				const untrackedVariants = active.length - variants.length;
				return {
					productId: p.id,
					tracked,
					onHand,
					...(variants.length > 0 ? { variants } : {}),
					...(untrackedVariants > 0 ? { untrackedVariants } : {}),
				};
			});
			return json({ items });
		},
	},
};
