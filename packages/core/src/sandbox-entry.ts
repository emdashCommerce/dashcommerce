/**
 * DashCommerce — runtime entry point.
 *
 * Loaded by the emdash runtime on the deployed server (or local dev). This
 * module and everything it transitively imports MUST remain sandbox-safe:
 *
 *   - No Node built-ins (`fs`, `path`, `crypto`, `child_process`, …).
 *   - No `require`.
 *   - All HTTP via `ctx.http.fetch` (honors `allowedHosts`).
 *   - All crypto via `crypto.subtle` (Web Crypto).
 *
 * Emdash's astro integration calls `createPlugin(options)` at build time
 * for native-format plugins (`format: "native"` + `entrypoint` in the
 * descriptor — see src/index.ts). `options` comes from the descriptor's
 * `options` field. We build a native `ResolvedPlugin` with `definePlugin`.
 *
 * emdash 0.28 note: route handlers are the NATIVE single-arg shape
 * `(ctx: RouteContext) => Promise<unknown>`, where `RouteContext` extends
 * `PluginContext` — so `ctx` carries both the request (`ctx.request`,
 * `ctx.input`) and the plugin surface (`ctx.storage`, `ctx.kv`, `ctx.http`…).
 * DashCommerce's route handlers are authored two-arg `(routeCtx, ctx)`; we
 * adapt them to the single-arg form below (passing the one context as both).
 * We deliberately do NOT use `adaptSandboxEntry` here: it flattens
 * `routeCtx.request` to `{ url, method, headers }` with no body, which would
 * break the Stripe webhook's raw-body signature verification.
 */

import {
	type FieldWidgetConfig,
	type PluginAdminConfig,
	type PluginAdminPage,
	type PluginCapability,
	type PluginContext,
	type PluginDescriptor,
	type PluginRoute,
	type PortableTextBlockConfig,
	type RouteContext,
	definePlugin,
} from "emdash";

import { productBeforeSave } from "./hooks/content";
import { cronHandler } from "./hooks/cron";
import { onActivate, onInstall } from "./hooks/install";
import { accountRoutes } from "./routes/account";
import { adminApiRoutes } from "./routes/admin-api";
import { cartRoutes } from "./routes/cart";
import { checkoutRoutes } from "./routes/checkout";
import { configCheckRoutes } from "./routes/config-check";
import { counterRoutes } from "./routes/counter";
import { customerPortalRoutes } from "./routes/customer-portal";
import { downloadsRoutes } from "./routes/downloads";
import { extensionApiRoutes } from "./routes/extension-api";
import { ordersPublicRoutes } from "./routes/orders-public";
import { productsPublicRoutes } from "./routes/products-public";
import { reviewsPublicRoutes } from "./routes/reviews-public";
import { skinsRoutes } from "./routes/skins";
import { stockRoutes } from "./routes/stock";
import { subscriptionsPublicRoutes } from "./routes/subscriptions-public";
import { vendorApplyRoutes } from "./routes/vendor-apply";
import { vendorSettingsRoutes } from "./routes/vendor-settings";
import { webhookRoutes } from "./routes/webhook";
import { DASHCOMMERCE_STORAGE } from "./storage-collections";
import { validateEmDashCompatibility } from "./version-check";

const DEFAULT_CAPABILITIES: PluginCapability[] = [
	"content:read",
	"content:write",
	"media:read",
	"users:read",
	"network:request",
	"email:send",
];
const DEFAULT_ALLOWED_HOSTS = ["api.stripe.com", "files.stripe.com"];

/** Declared request policy (EmDash 1.1+). Omitted on routes that use legacy JSON parse. */
type CommerceRouteRequestDecl = {
	body: "none" | "json" | "text" | "bytes" | "form-data";
	maxBytes?: number;
	headers?: string[];
};

/**
 * DashCommerce's route handlers are authored in the two-arg convention
 * `(routeCtx, ctx)` — `routeCtx` for request data (`.request`, `.input`) and
 * `ctx` for the plugin surface. In emdash's native format both are the same
 * `RouteContext` (which extends `PluginContext`), so a single context serves
 * as both. This is the loose entry shape those route maps satisfy.
 */
type CommerceRouteEntry = {
	public?: boolean;
	/** EmDash permission a private route needs. Unset means EmDash's `plugins:manage` (Admins). */
	permission?: string;
	methods?: Array<"GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE">;
	request?: CommerceRouteRequestDecl;
	response?: "json" | "raw";
	input?: PluginRoute["input"];
	handler: (routeCtx: RouteContext, ctx: PluginContext) => Promise<unknown>;
};

const HOOKS = {
	"content:beforeSave": { handler: productBeforeSave },
	cron: { handler: cronHandler },
	"plugin:install": { handler: onInstall },
	"plugin:activate": { handler: onActivate },
};

export { withPrecalculatedTax } from "./cart/pricing-policy";
export type { PrecalculatedTax } from "./cart/pricing-policy";

export const ROUTES = {
	...cartRoutes,
	...checkoutRoutes,
	...configCheckRoutes,
	...accountRoutes,
	...customerPortalRoutes,
	...downloadsRoutes,
	...extensionApiRoutes,
	...ordersPublicRoutes,
	...productsPublicRoutes,
	...reviewsPublicRoutes,
	...subscriptionsPublicRoutes,
	...stockRoutes,
	...vendorSettingsRoutes,
	...vendorApplyRoutes,
	...webhookRoutes,
	...skinsRoutes,
	...adminApiRoutes,
	...counterRoutes,
} as unknown as Record<string, CommerceRouteEntry>;

/**
 * Adapt the authored two-arg route handlers into emdash's native single-arg
 * `PluginRoute` form. `RouteContext` extends `PluginContext`, so the one
 * `ctx` is passed as both arguments. `public`, `input` and `permission` pass
 * through.
 *
 * Do not default `response: "raw"`. That field does not exist on EmDash 0.37
 * `PluginRoute` (typecheck fails), and on unpatched 1.x it requires
 * `pluginResponse()` and strips `Set-Cookie`. Raw `Response` passthrough is
 * the patched dispatch duck-type, not the official `response: "raw"` path.
 */
export function toNativeRoutes(
	routes: Record<string, CommerceRouteEntry>,
): Record<string, PluginRoute> {
	const out: Record<string, PluginRoute> = {};
	for (const [name, route] of Object.entries(routes)) {
		out[name] = {
			public: route.public,
			input: route.input,
			handler: (ctx) => route.handler(ctx, ctx),
			...(route.permission ? { permission: route.permission } : {}),
			...(route.methods ? { methods: route.methods } : {}),
			...(route.request ? { request: route.request } : {}),
			...(route.response ? { response: route.response } : {}),
		} as PluginRoute;
	}
	return out;
}

/**
 * emdash's `PluginDefinition.storage` requires an `indexes` array on every
 * collection; the descriptor's `storage` declaration leaves it optional.
 * Normalize to the runtime shape.
 */
function toStorageConfig(
	decl: NonNullable<PluginDescriptor["storage"]>,
): Record<string, { indexes: string[]; uniqueIndexes?: string[] }> {
	const out: Record<string, { indexes: string[]; uniqueIndexes?: string[] }> = {};
	for (const [name, cfg] of Object.entries(decl)) {
		out[name] = { indexes: cfg.indexes ?? [], uniqueIndexes: cfg.uniqueIndexes };
	}
	return out;
}

export interface CreatePluginOptions {
	id?: string;
	version?: string;
	capabilities?: PluginCapability[];
	allowedHosts?: string[];
	/**
	 * EmDash version for runtime compatibility check.
	 * Passed from the descriptor after build-time detection.
	 */
	emdashVersion?: string;
}

/**
 * Static admin page list — must match src/index.ts adminPages. Populates
 * `admin.pages`, which the emdash plugin-manager API reads to set
 * `hasAdminPages` and show the Settings gear link on the Plugins page.
 */
const ADMIN_PAGES: PluginAdminPage[] = [
	{ path: "/orders", label: "Orders", icon: "shopping-bag" },
	{ path: "/counter", label: "Counter sale", icon: "credit-card" },
	{ path: "/customers", label: "Customers", icon: "users" },
	{ path: "/coupons", label: "Coupons", icon: "tag" },
	{ path: "/shipping", label: "Shipping", icon: "truck" },
	{ path: "/tax", label: "Tax", icon: "percent" },
	{ path: "/subscriptions", label: "Subscriptions", icon: "repeat" },
	{ path: "/reviews", label: "Reviews", icon: "message-square" },
	{ path: "/vendors", label: "Vendors", icon: "store" },
	{ path: "/menus", label: "Menus", icon: "list" },
	{ path: "/reports", label: "Reports", icon: "bar-chart" },
	{ path: "/appearance", label: "Appearance", icon: "palette" },
	{ path: "/storefront-text", label: "Storefront text", icon: "type" },
	{ path: "/settings", label: "Settings", icon: "settings" },
];

const ADMIN_WIDGETS: NonNullable<PluginAdminConfig["widgets"]> = [
	{ id: "revenue-snapshot", title: "Revenue", size: "half" },
	{ id: "low-stock-alerts", title: "Low Stock", size: "half" },
	{ id: "recent-orders", title: "Recent Orders", size: "full" },
	{ id: "pending-reviews", title: "Pending Reviews", size: "third" },
	{ id: "failed-subscriptions", title: "Failed Renewals", size: "third" },
];

// Custom content-field widgets this plugin provides. The content editor
// resolves `widget: "dashcommerce:<name>"` on a field to the React
// component exported from `admin/entry.tsx` under `fields[name]`.
const FIELD_WIDGETS: FieldWidgetConfig[] = [
	{
		name: "vendor-select",
		label: "Vendor picker",
		fieldTypes: ["string"],
	},
	{
		name: "price-map",
		label: "Price map (multi-currency)",
		fieldTypes: ["json"],
	},
	{
		name: "product-picker",
		label: "Grouped product picker",
		fieldTypes: ["json"],
	},
];

const PORTABLE_TEXT_BLOCKS: PortableTextBlockConfig[] = [
	{
		type: "product-embed",
		label: "Embed Product",
		icon: "package",
		description: "Embed a single product card inline.",
	},
	{
		type: "product-grid",
		label: "Product Grid",
		icon: "grid",
		description: "Grid of products from a category.",
	},
	{
		type: "review-quote",
		label: "Review Quote",
		icon: "message-circle",
		description: "Inline quote from an approved review.",
	},
];

/**
 * Native-format entry called by emdash with the options serialized from the
 * descriptor (see src/index.ts). Returns a `ResolvedPlugin` ready for the
 * HookPipeline.
 */
export function createPlugin(options: CreatePluginOptions = {}) {
	// Validate EmDash version compatibility before initializing the plugin
	// The version is detected at build time in the descriptor and passed here
	validateEmDashCompatibility(options.emdashVersion);

	return definePlugin({
		id: options.id ?? "dashcommerce",
		version: options.version ?? "0.0.0",
		capabilities: options.capabilities ?? DEFAULT_CAPABILITIES,
		allowedHosts: options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS,
		storage: toStorageConfig(DASHCOMMERCE_STORAGE),
		hooks: HOOKS,
		routes: toNativeRoutes(ROUTES),
		admin: {
			pages: ADMIN_PAGES,
			widgets: ADMIN_WIDGETS,
			fieldWidgets: FIELD_WIDGETS,
			portableTextBlocks: PORTABLE_TEXT_BLOCKS,
		},
	});
}

/**
 * Default export kept for direct-import consumers + tests that read the raw
 * `{ hooks, routes }` definition without going through `createPlugin`.
 */
export default { hooks: HOOKS, routes: ROUTES };
