import {
	type PluginAdminPage,
	type PluginCapability,
	type PluginContext,
	type PluginDescriptor,
	type PluginRoute,
	type RouteContext,
	definePlugin,
} from "emdash";

import { adminApiRoutes, publicRoutes } from "./admin-api";

type RouteRequestDecl = {
	body: "none" | "json" | "text" | "bytes" | "form-data";
	maxBytes?: number;
	headers?: string[];
};

type RouteEntry = {
	public?: boolean;
	permission?: string;
	methods?: Array<"GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE">;
	request?: RouteRequestDecl;
	handler: (routeCtx: RouteContext, ctx: PluginContext) => Promise<unknown>;
};

const DEFAULT_CAPABILITIES: PluginCapability[] = ["network:request"];
const ADMIN_PAGES: PluginAdminPage[] = [{ path: "/settings", label: "Newsletter", icon: "mail" }];

export const ROUTES = {
	...adminApiRoutes,
	...publicRoutes,
} as unknown as Record<string, RouteEntry>;

export function toNativeRoutes(routes: Record<string, RouteEntry>): Record<string, PluginRoute> {
	const out: Record<string, PluginRoute> = {};
	for (const [name, route] of Object.entries(routes)) {
		out[name] = {
			public: route.public,
			handler: (ctx) => route.handler(ctx, ctx),
			...(route.permission ? { permission: route.permission } : {}),
			...(route.methods ? { methods: route.methods } : {}),
			...(route.request ? { request: route.request } : {}),
		} as PluginRoute;
	}
	return out;
}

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
}

export function createPlugin(options: CreatePluginOptions = {}) {
	return definePlugin({
		id: options.id ?? "dashcommerce-newsletter",
		version: options.version ?? "0.0.0",
		capabilities: options.capabilities ?? DEFAULT_CAPABILITIES,
		allowedHosts: options.allowedHosts ?? ["gudletter.com"],
		storage: toStorageConfig({
			settings: { indexes: ["updatedAt"] },
		}),
		hooks: {},
		routes: toNativeRoutes(ROUTES),
		admin: {
			pages: ADMIN_PAGES,
		},
	});
}

export default { hooks: {}, routes: ROUTES };
