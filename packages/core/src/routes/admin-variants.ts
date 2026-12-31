/**
 * Admin variant CRUD and a product picker list for the Variants page.
 *
 *   GET    admin/products              — content products (id, title, type, sku)
 *   GET    admin/variants?productId=   — all variants for a product (incl. inactive)
 *   POST   admin/variants              — create
 *   POST   admin/variants/item?id=     — update
 *   DELETE admin/variants/item?id=     — delete
 *
 * Backed by `products/variants.ts`. Editors may call these (same as coupons).
 */

import type { PluginContext, RouteContext } from "emdash";
import { normalizeProductFields } from "../products/normalize";
import {
	VariantValidationError,
	type VariantWriteInput,
	createVariant,
	deleteVariant,
	getVariant,
	listVariantsForProduct,
	updateVariant,
} from "../products/variants";
import { EDITOR_ROUTE_PERMISSION } from "./route-permissions";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function getCtx(routeCtx: RouteContext, _ctx?: PluginContext): PluginContext {
	return (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
}

function queryOrPath(
	req: Request,
	queryKey: string,
	pathToken: string,
	offset = 1,
): string | undefined {
	const url = new URL(req.url);
	const q = url.searchParams.get(queryKey);
	if (q && q.length > 0) return q;
	const parts = url.pathname.split("/").filter(Boolean);
	const idx = parts.lastIndexOf(pathToken);
	return idx === -1 ? undefined : parts[idx + offset];
}

function variantError(err: unknown): Response {
	if (err instanceof VariantValidationError) {
		const notFound = err.message === "variant not found";
		return json({ error: err.message }, notFound ? 404 : 400);
	}
	return json({ error: err instanceof Error ? err.message : "Variant request failed" }, 500);
}

export interface AdminProductListItem {
	id: string;
	slug?: string;
	title: string;
	type: string;
	sku: string;
}

interface AdminProductsCursor {
	query: string;
	contentCursor?: string;
	offset: number;
}

function encodeAdminProductsCursor(cursor: AdminProductsCursor): string {
	return encodeURIComponent(JSON.stringify(cursor));
}

function decodeAdminProductsCursor(raw: string | null, query: string): AdminProductsCursor | null {
	if (!raw) return { query, offset: 0 };
	if (raw.length > 4096) return null;
	try {
		const parsed = JSON.parse(decodeURIComponent(raw)) as Partial<AdminProductsCursor>;
		if (
			parsed.query !== query ||
			!Number.isSafeInteger(parsed.offset) ||
			(parsed.offset ?? -1) < 0 ||
			(parsed.contentCursor !== undefined && typeof parsed.contentCursor !== "string")
		) {
			return null;
		}
		return {
			query,
			contentCursor: parsed.contentCursor,
			offset: parsed.offset as number,
		};
	} catch {
		return null;
	}
}

async function listAdminProducts(ctx: PluginContext, req: Request): Promise<Response> {
	if (!ctx.content) return json({ items: [], cursor: null, hasMore: false });
	const url = new URL(req.url);
	const query = (url.searchParams.get("q") ?? "").trim().toLocaleLowerCase().slice(0, 100);
	const limitParam = Number.parseInt(url.searchParams.get("limit") ?? "50", 10);
	const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 100) : 50;
	const pageCursor = decodeAdminProductsCursor(url.searchParams.get("cursor"), query);
	if (!pageCursor) return json({ error: "invalid_cursor" }, 400);
	let contentCursor = pageCursor.contentCursor;
	let offset = pageCursor.offset;
	let nextCursor: string | null = null;
	try {
		const items: AdminProductListItem[] = [];
		while (items.length < limit) {
			const result = await ctx.content.list("products", {
				limit: 100,
				...(contentCursor ? { cursor: contentCursor } : {}),
			});
			for (let index = offset; index < result.items.length; index++) {
				const it = result.items[index];
				if (!it) continue;
				const data = normalizeProductFields(it.data as Record<string, unknown>);
				if (
					data.type !== "grouped" &&
					(!query || `${data.title} ${data.sku}`.toLocaleLowerCase().includes(query))
				) {
					const slug =
						typeof it.slug === "string"
							? it.slug
							: typeof (it.data as { slug?: unknown }).slug === "string"
								? (it.data as { slug: string }).slug
								: undefined;
					items.push({
						id: it.id,
						...(slug ? { slug } : {}),
						title: data.title,
						type: data.type,
						sku: data.sku,
					});
					if (items.length === limit) {
						const followingIndex = index + 1;
						nextCursor =
							followingIndex < result.items.length
								? encodeAdminProductsCursor({ query, contentCursor, offset: followingIndex })
								: result.hasMore && result.cursor
									? encodeAdminProductsCursor({
											query,
											contentCursor: result.cursor,
											offset: 0,
										})
									: null;
						break;
					}
				}
			}
			if (items.length === limit || !result.hasMore || !result.cursor) break;
			contentCursor = result.cursor;
			offset = 0;
		}
		return json({ items, cursor: nextCursor, hasMore: nextCursor !== null });
	} catch (err) {
		ctx.log.error("admin/products list failed", {
			error: err instanceof Error ? err.message : String(err),
		});
		return json(
			{
				error: "query_failed",
				message: err instanceof Error ? err.message : "Could not list products",
			},
			500,
		);
	}
}

async function listAdminVariants(ctx: PluginContext, req: Request): Promise<Response> {
	const productId = new URL(req.url).searchParams.get("productId");
	if (!productId) return json({ error: "productId required" }, 400);
	try {
		const listed = await listVariantsForProduct(ctx, productId, { limit: 200 });
		return json({
			items: listed.items,
			cursor: listed.cursor,
			hasMore: listed.hasMore,
		});
	} catch (err) {
		ctx.log.error("admin/variants list failed", {
			error: err instanceof Error ? err.message : String(err),
		});
		return json(
			{
				error: "query_failed",
				message: err instanceof Error ? err.message : "Could not list variants",
			},
			500,
		);
	}
}

export const adminVariantRoutes = {
	"admin/products": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			listAdminProducts(getCtx(routeCtx, _c), routeCtx.request),
	},
	"admin/variants": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (routeCtx.request.method === "POST") {
				try {
					const variant = await createVariant(ctx, (routeCtx.input ?? {}) as VariantWriteInput);
					return json({ variant }, 201);
				} catch (err) {
					return variantError(err);
				}
			}
			return listAdminVariants(ctx, routeCtx.request);
		},
	},
	"admin/variants/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "variants");
			if (!id) return json({ error: "Missing variant id" }, 400);
			if (routeCtx.request.method === "DELETE") {
				const existing = await getVariant(ctx, id);
				if (!existing) return json({ error: "variant not found" }, 404);
				await deleteVariant(ctx, id);
				return json({ ok: true });
			}
			try {
				const variant = await updateVariant(ctx, id, (routeCtx.input ?? {}) as VariantWriteInput);
				return json({ variant });
			} catch (err) {
				return variantError(err);
			}
		},
	},
};
