/**
 * Mailer runtime entry. Sandbox-safe: Web Crypto, `ctx.http.fetch`, no
 * Node built-ins in this import graph (SMTP's nodemailer load is a
 * dynamic import inside the smtp adapter, Node-only).
 */

import {
	type PluginAdminPage,
	type PluginCapability,
	type PluginContext,
	type PluginDescriptor,
	type PluginRoute,
	type RouteContext,
	definePlugin,
} from "emdash";

import { adminApiRoutes } from "./admin-api";
import { EMAIL_TRANSPORT_CAPABILITY, deliverEmail } from "./email-deliver";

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

const DEFAULT_CAPABILITIES: PluginCapability[] = [
	"network:request",
	"email:send",
	EMAIL_TRANSPORT_CAPABILITY,
];

const ADMIN_PAGES: PluginAdminPage[] = [{ path: "/settings", label: "Mailer", icon: "mail" }];

const HOOKS = {
	"email:deliver": {
		exclusive: true as const,
		handler: deliverEmail,
	},
};

export const ROUTES = adminApiRoutes as unknown as Record<string, RouteEntry>;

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
		id: options.id ?? "dashcommerce-mailer",
		version: options.version ?? "0.0.0",
		capabilities: options.capabilities ?? DEFAULT_CAPABILITIES,
		allowedHosts: options.allowedHosts ?? ["api.resend.com", "api.postmarkapp.com"],
		storage: toStorageConfig({
			settings: { indexes: ["updatedAt"] },
		}),
		hooks: HOOKS,
		routes: toNativeRoutes(ROUTES),
		admin: {
			pages: ADMIN_PAGES,
		},
	});
}

export default { hooks: HOOKS, routes: ROUTES };
