/**
 * Authorised extension API.
 *
 * EmDash plugins cannot call each other's routes in-process: PluginContext
 * has no invokeRoute, and that host method is not exposed inside a sandbox.
 * A sibling plugin (for example @dashcommerce/pod) must HTTP-call these
 * public routes with `X-DashCommerce-Extension-Secret` matching
 * `settings:extensionSecret`.
 *
 * Route names are exact-match; ids go on the query string.
 */

import type { PluginContext, RouteContext } from "emdash";
import { loadOrder, loadOrderItems, ordersStore } from "../orders/create";
import { listIntegrationEvents } from "../orders/integration-events";
import {
	InvalidOrderTransitionError,
	OrderNotFoundError,
	OrderStockHoldError,
	applyOrderStatusChange,
} from "../orders/transition";
import { listVariantsForProduct } from "../products/variants";
import type { IntegrationEventType, Order, OrderTracking } from "../types";

export const EXTENSION_SECRET_HEADER = "x-dashcommerce-extension-secret";
export const EXTENSION_SECRET_SETTING = "extensionSecret";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i += 1) {
		diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
	}
	return diff === 0;
}

function constantTimeEqual(a: string, b: string): boolean {
	const enc = new TextEncoder();
	return constantTimeEqualBytes(enc.encode(a), enc.encode(b));
}

function bearerToken(authorization: string | null): string | null {
	if (!authorization) return null;
	const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
	return match?.[1]?.trim() ?? null;
}

async function requireExtensionAuth(
	routeCtx: RouteContext,
	ctx: PluginContext,
): Promise<Response | null> {
	const configured = await ctx.kv.get<string>(`settings:${EXTENSION_SECRET_SETTING}`);
	if (typeof configured !== "string" || configured.length === 0) {
		return json(
			{
				error: "extension_secret_not_configured",
				message:
					"Set settings:extensionSecret in DashCommerce Settings (Extensions) before calling these routes.",
			},
			503,
		);
	}
	const presented =
		routeCtx.request.headers.get(EXTENSION_SECRET_HEADER) ??
		bearerToken(routeCtx.request.headers.get("authorization"));
	if (!presented || !constantTimeEqual(presented, configured)) {
		return json({ error: "unauthorized" }, 401);
	}
	return null;
}

function query(req: Request, name: string): string | null {
	return new URL(req.url).searchParams.get(name);
}

const EVENT_TYPES = new Set<IntegrationEventType>([
	"order.paid",
	"order.cancelled",
	"order.refunded",
]);

function parseTracking(body: Record<string, unknown>): OrderTracking | undefined {
	const trackingNumber = typeof body.trackingNumber === "string" ? body.trackingNumber.trim() : "";
	const carrier =
		typeof body.trackingCarrier === "string"
			? body.trackingCarrier.trim()
			: typeof body.carrier === "string"
				? body.carrier.trim()
				: "";
	const trackingUrl = typeof body.trackingUrl === "string" ? body.trackingUrl.trim() : "";
	if (!trackingNumber && !carrier && !trackingUrl) return undefined;
	return {
		...(carrier ? { carrier } : {}),
		...(trackingNumber ? { trackingNumber } : {}),
		...(trackingUrl ? { trackingUrl } : {}),
	};
}

const AUTH_HEADERS = [EXTENSION_SECRET_HEADER, "authorization"];

export const extensionApiRoutes = {
	"extension/orders/item": {
		public: true,
		methods: ["GET"],
		request: { body: "none" as const, headers: AUTH_HEADERS },
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const denied = await requireExtensionAuth(routeCtx, ctx);
			if (denied) return denied;
			const id = query(routeCtx.request, "id");
			if (!id) return json({ error: "id required" }, 400);
			const order = await loadOrder(ctx, id);
			if (!order) return json({ error: "Order not found" }, 404);
			const items = await loadOrderItems(ctx, id);
			return json({ order, items });
		},
	},

	"extension/orders": {
		public: true,
		methods: ["GET"],
		request: { body: "none" as const, headers: AUTH_HEADERS },
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const denied = await requireExtensionAuth(routeCtx, ctx);
			if (denied) return denied;
			const url = new URL(routeCtx.request.url);
			const since = url.searchParams.get("since") ?? undefined;
			const cursor = url.searchParams.get("cursor") ?? undefined;
			const limit = Math.min(
				100,
				Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50),
			);
			const result = await ordersStore(ctx).query({
				limit: 200,
				...(cursor ? { cursor } : {}),
			});
			let items = result.items.map((r) => ({ ...(r.data as Order), id: r.id }));
			if (since) items = items.filter((o) => o.updatedAt >= since);
			items.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
			const sliced = items.slice(0, limit);
			return json({
				items: sliced,
				cursor: result.cursor,
				hasMore: items.length > limit || Boolean(result.hasMore),
			});
		},
	},

	"extension/events": {
		public: true,
		methods: ["GET"],
		request: { body: "none" as const, headers: AUTH_HEADERS },
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const denied = await requireExtensionAuth(routeCtx, ctx);
			if (denied) return denied;
			const url = new URL(routeCtx.request.url);
			const since = url.searchParams.get("since") ?? undefined;
			const cursor = url.searchParams.get("cursor") ?? undefined;
			const orderId = url.searchParams.get("orderId") ?? undefined;
			const typeRaw = url.searchParams.get("type");
			const type =
				typeRaw && EVENT_TYPES.has(typeRaw as IntegrationEventType)
					? (typeRaw as IntegrationEventType)
					: undefined;
			if (typeRaw && !type) {
				return json({ error: "type must be order.paid, order.cancelled or order.refunded" }, 400);
			}
			const limit = Number.parseInt(url.searchParams.get("limit") ?? "50", 10);
			const listed = await listIntegrationEvents(ctx, {
				since,
				cursor,
				orderId,
				type,
				limit,
			});
			return json(listed);
		},
	},

	"extension/products/variants": {
		public: true,
		methods: ["GET"],
		request: { body: "none" as const, headers: AUTH_HEADERS },
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const denied = await requireExtensionAuth(routeCtx, ctx);
			if (denied) return denied;
			const productId = query(routeCtx.request, "productId");
			if (!productId) return json({ error: "productId required" }, 400);
			const cursor = query(routeCtx.request, "cursor") ?? undefined;
			const listed = await listVariantsForProduct(ctx, productId, {
				cursor,
				limit: 200,
			});
			return json(listed);
		},
	},

	"extension/orders/fulfill": {
		public: true,
		methods: ["POST"],
		request: { body: "json" as const, headers: AUTH_HEADERS },
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const denied = await requireExtensionAuth(routeCtx, ctx);
			if (denied) return denied;
			const body = (routeCtx.input ?? {}) as Record<string, unknown>;
			const orderId =
				(typeof body.orderId === "string" && body.orderId.trim()) ||
				query(routeCtx.request, "id") ||
				"";
			if (!orderId) return json({ error: "orderId required" }, 400);
			const tracking = parseTracking(body);
			try {
				const { order } = await applyOrderStatusChange(ctx, orderId, "completed", {
					...(tracking ? { tracking } : {}),
				});
				return json({ order });
			} catch (err) {
				if (err instanceof OrderNotFoundError) {
					return json({ error: "Order not found" }, 404);
				}
				if (err instanceof InvalidOrderTransitionError) {
					return json({ error: err.message }, 400);
				}
				if (err instanceof OrderStockHoldError) {
					return json({ error: err.message }, 409);
				}
				return json({ error: err instanceof Error ? err.message : "Could not fulfill" }, 400);
			}
		},
	},
};
