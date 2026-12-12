import type { PluginContext, RouteContext } from "emdash";
import { resolveEncryptionSecret } from "./crypto";
import { inspectNewsletterEnv } from "./env";
import { collectEnv } from "./env-collect";
import {
	createNewsletterHandlerFromResolved,
	resolveNewsletterProvider,
	testNewsletterConnection,
} from "./resolve";
import { EDITOR_ROUTE_PERMISSION } from "./route-permissions";
import {
	type NewsletterSettingsPatch,
	applySettingsPatch,
	loadStoredSettings,
	saveStoredSettings,
	toPublicSettings,
} from "./settings";
import type { FetchLike } from "./types";

function pluginFetch(ctx: PluginContext): FetchLike | undefined {
	const fetchFn = ctx.http?.fetch;
	if (!fetchFn) return undefined;
	return (input, init) => fetchFn(String(input instanceof Request ? input.url : input), init);
}

const EMDASH_ADMIN_ROLE = 50;

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function isAdmin(routeCtx: RouteContext): boolean {
	const role = routeCtx.user?.role;
	return typeof role === "number" && role >= EMDASH_ADMIN_ROLE;
}

function adminOnly(message: string): Response {
	return json({ error: { code: "ADMIN_ONLY", message } }, 403);
}

function getCtx(routeCtx: RouteContext, ctx?: PluginContext): PluginContext {
	return (ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
}

function envOf(ctx: PluginContext): Record<string, string | undefined> {
	return collectEnv(ctx);
}

async function readInput(routeCtx: RouteContext): Promise<Record<string, unknown>> {
	const input = routeCtx.input;
	if (input && typeof input === "object" && !Array.isArray(input)) {
		return input as Record<string, unknown>;
	}
	try {
		const text = await routeCtx.request.clone().text();
		if (!text.trim()) return {};
		const parsed: unknown = JSON.parse(text);
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function fetchOf(ctx: PluginContext): FetchLike | undefined {
	return pluginFetch(ctx);
}

async function settingsPayload(ctx: PluginContext) {
	const env = envOf(ctx);
	const encryption = resolveEncryptionSecret(env);
	const stored = await loadStoredSettings(ctx.storage);
	const admin = await toPublicSettings(stored, encryption?.secret ?? null);
	const resolved = await resolveNewsletterProvider(ctx.storage, env, { fetch: fetchOf(ctx) });
	return {
		settings: admin,
		source: resolved.source,
		disabled: resolved.disabled,
		env: inspectNewsletterEnv(env),
		encryption: {
			ready: Boolean(encryption),
			envVar: encryption?.envVar ?? null,
		},
	};
}

async function requestForHandler(routeCtx: RouteContext): Promise<Request> {
	const req = routeCtx.request;
	if (!req.bodyUsed) return req;
	return new Request(req.url, {
		method: req.method,
		headers: req.headers,
		body: JSON.stringify(routeCtx.input ?? {}),
	});
}

export const adminApiRoutes = {
	settings: {
		permission: EDITOR_ROUTE_PERMISSION,
		methods: ["GET", "PUT"] as Array<"GET" | "PUT">,
		handler: async (routeCtx: RouteContext, pluginCtx?: PluginContext) => {
			const ctx = getCtx(routeCtx, pluginCtx);
			if (routeCtx.request.method.toUpperCase() === "PUT") {
				if (!isAdmin(routeCtx)) {
					return adminOnly("Only an admin can change newsletter settings.");
				}
				const patch = (await readInput(routeCtx)) as NewsletterSettingsPatch;
				const applied = await applySettingsPatch(
					await loadStoredSettings(ctx.storage),
					patch,
					envOf(ctx),
				);
				if (!applied.ok) {
					return json(
						{ error: applied.error, message: applied.error, errors: applied.errors },
						400,
					);
				}
				await saveStoredSettings(ctx.storage, applied.stored);
				return json({ ok: true, ...(await settingsPayload(ctx)) });
			}
			return json(await settingsPayload(ctx));
		},
	},

	test: {
		methods: ["POST"] as Array<"POST">,
		handler: async (routeCtx: RouteContext, pluginCtx?: PluginContext) => {
			if (!isAdmin(routeCtx)) {
				return adminOnly("Only an admin can test the newsletter connection.");
			}
			const ctx = getCtx(routeCtx, pluginCtx);
			const result = await testNewsletterConnection(ctx.storage, envOf(ctx), {
				fetch: fetchOf(ctx),
			});
			return json(result, result.ok ? 200 : 400);
		},
	},
};

export const publicRoutes = {
	subscribe: {
		public: true,
		methods: ["POST"] as Array<"POST">,
		handler: async (routeCtx: RouteContext, pluginCtx?: PluginContext) => {
			const ctx = getCtx(routeCtx, pluginCtx);
			const handle = await createNewsletterHandlerFromResolved(ctx.storage, envOf(ctx), {
				fetch: fetchOf(ctx),
				source: "website",
			});
			return handle(await requestForHandler(routeCtx));
		},
	},
};

export { EDITOR_ROUTE_PERMISSION };
