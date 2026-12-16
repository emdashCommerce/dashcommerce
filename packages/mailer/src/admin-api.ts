/**
 * Protected admin routes. No `public: true`; EmDash session middleware
 * gates them. PUT /settings and POST /test also check Admin role.
 */

import type { PluginContext, RouteContext } from "emdash";
import { resolveEncryptionSecret } from "./crypto";
import { EMAIL_DELIVER_HOOK, EMDASH_EMAIL_SETTINGS_PATH } from "./email-deliver";
import { inspectMailerEnv } from "./env";
import { collectEnv } from "./env-collect";
import { pluginFetch } from "./plugin-fetch";
import { resolveMailer } from "./resolve";
import { EDITOR_ROUTE_PERMISSION } from "./route-permissions";
import {
	type MailerSettingsPatch,
	applySettingsPatch,
	loadStoredSettings,
	saveStoredSettings,
	toPublicSettings,
} from "./settings";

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

async function settingsPayload(ctx: PluginContext) {
	const env = envOf(ctx);
	const encryption = resolveEncryptionSecret(env);
	const stored = await loadStoredSettings(ctx.storage);
	const admin = await toPublicSettings(stored, encryption?.secret ?? null);
	const resolved = await resolveMailer(ctx.storage, env, {
		fetch: pluginFetch(ctx),
	});
	return {
		settings: admin,
		source: resolved.source,
		provider: resolved.provider,
		from: resolved.from ?? null,
		configured: resolved.source !== "console",
		env: inspectMailerEnv(env),
		encryption: {
			ready: Boolean(encryption),
			envVar: encryption?.envVar ?? null,
		},
		emdash: {
			pluginId: ctx.plugin?.id ?? "dashcommerce-mailer",
			hook: EMAIL_DELIVER_HOOK,
			settingsPath: EMDASH_EMAIL_SETTINGS_PATH,
		},
	};
}

export const adminApiRoutes = {
	settings: {
		permission: EDITOR_ROUTE_PERMISSION,
		methods: ["GET", "PUT"] as Array<"GET" | "PUT">,
		handler: async (routeCtx: RouteContext, pluginCtx?: PluginContext) => {
			const ctx = getCtx(routeCtx, pluginCtx);
			const method = routeCtx.request.method.toUpperCase();
			if (method === "PUT") {
				if (!isAdmin(routeCtx)) {
					return adminOnly("Only an admin can change mailer settings.");
				}
				const patch = (await readInput(routeCtx)) as MailerSettingsPatch;
				const env = envOf(ctx);
				const current = await loadStoredSettings(ctx.storage);
				const applied = await applySettingsPatch(current, patch, env);
				if (!applied.ok) {
					return json(
						{
							error: applied.error,
							message: applied.error,
							errors: applied.errors,
						},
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
				return adminOnly("Only an admin can send a test email.");
			}
			const ctx = getCtx(routeCtx, pluginCtx);
			const body = await readInput(routeCtx);
			const to = typeof body.to === "string" ? body.to.trim() : "";
			if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
				return json({ ok: false, error: "Enter a recipient email address." }, 400);
			}
			const env = envOf(ctx);
			const resolved = await resolveMailer(ctx.storage, env, {
				fetch: pluginFetch(ctx),
			});
			const result = await resolved.mailer.send({
				to,
				subject: "DashCommerce mailer test",
				text: "This is a test email from the DashCommerce Mailer admin. If you received it, the provider is working.",
				html: "<p>This is a test email from the DashCommerce Mailer admin. If you received it, the provider is working.</p>",
			});
			if (!result.ok) {
				return json(
					{
						ok: false,
						error: result.error,
						provider: result.provider,
						source: resolved.source,
					},
					502,
				);
			}
			return json({
				ok: true,
				id: result.id ?? null,
				provider: result.provider,
				source: resolved.source,
				delivered: resolved.source !== "console",
				message:
					resolved.source === "console"
						? "No email provider is active, so this was logged on the server instead of delivered."
						: `Test email sent via ${result.provider}.`,
			});
		},
	},
};

export { EDITOR_ROUTE_PERMISSION };
