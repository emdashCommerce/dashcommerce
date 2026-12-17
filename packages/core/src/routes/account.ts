/**
 * Buyer accounts. Every route here is public (buyers are not EmDash users)
 * and checks its own guard: the store must have accounts on, a POST must
 * come from the store's own origin, and account data needs a session.
 *
 * Plugin routes never set the session cookie; the storefront's
 * /account/verify page does (see `astro/account.ts`).
 */

import type { PluginContext, RouteContext } from "emdash";
import {
	accountsEnabled,
	hashToken,
	newToken,
	normalizeEmail,
	SIGN_IN_TTL_MS,
} from "../accounts/tokens";
import { consumeSignInToken, createSession, signInCustomer } from "../accounts/sessions";
import { sendSignInLink } from "../emails/sign-in-link";
import { getPublicSiteUrl } from "../util/site-url";

const EMAIL_COOLDOWN_MS = 60_000;
const IP_LIMIT_PER_HOUR = 10;

export function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function isValidEmail(value: string): boolean {
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function siteOrigin(ctx: PluginContext): string | null {
	try {
		return new URL(getPublicSiteUrl(ctx)).origin;
	} catch {
		return null;
	}
}

/** A POST counts only when the browser says it came from this store. */
export function isSameOrigin(ctx: PluginContext, request: Request): boolean {
	const origin = request.headers.get("origin");
	const own = siteOrigin(ctx);
	return !!origin && !!own && origin === own;
}

function pluginCtx(routeCtx: RouteContext, ctx?: PluginContext): PluginContext {
	return (ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
}

/** Counts one request against `key`; true while the count is within `limit`. */
async function underLimit(ctx: PluginContext, key: string, limit: number): Promise<boolean> {
	const count = ((await ctx.kv.get<number>(key)) ?? 0) + 1;
	await ctx.kv.set(key, count);
	return count <= limit;
}

async function handleSignInLink(routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> {
	const ctx = pluginCtx(routeCtx, _ctx);
	if (!(await accountsEnabled(ctx))) return json({ error: "Not found" }, 404);
	if (!isSameOrigin(ctx, routeCtx.request)) return json({ error: "Bad origin" }, 403);

	// Same answer whatever happens below, so it never says whether an
	// email is known, was sent to, or hit a limit.
	const sent = json({ sent: true });
	const input = (routeCtx.input ?? {}) as { email?: unknown };
	const email = normalizeEmail(typeof input.email === "string" ? input.email : "");
	if (!isValidEmail(email)) return sent;

	const ip = routeCtx.requestMeta?.ip;
	if (ip) {
		const hour = new Date().toISOString().slice(0, 13);
		if (!(await underLimit(ctx, `state:signInIp:${ip}:${hour}`, IP_LIMIT_PER_HOUR))) return sent;
	}
	const emailKey = `state:signInSentAt:${email}`;
	const last = Date.parse((await ctx.kv.get<string>(emailKey)) ?? "");
	if (Number.isFinite(last) && Date.now() - last < EMAIL_COOLDOWN_MS) return sent;
	await ctx.kv.set(emailKey, new Date().toISOString());

	const token = newToken();
	await ctx.kv.set(`state:signIn:${await hashToken(token)}`, {
		email,
		expiresAt: new Date(Date.now() + SIGN_IN_TTL_MS).toISOString(),
	});
	const url = `${getPublicSiteUrl(ctx).replace(/\/$/, "")}/account/verify?token=${token}`;
	await sendSignInLink(ctx, email, url, SIGN_IN_TTL_MS / 60_000);
	return sent;
}

const EXPIRED = "This sign-in link has expired or was already used.";

async function handleVerify(routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> {
	const ctx = pluginCtx(routeCtx, _ctx);
	if (!(await accountsEnabled(ctx))) return json({ error: "Not found" }, 404);
	if (!isSameOrigin(ctx, routeCtx.request)) return json({ error: "Bad origin" }, 403);
	const input = (routeCtx.input ?? {}) as { token?: unknown };
	const email = await consumeSignInToken(ctx, typeof input.token === "string" ? input.token : "");
	if (!email) return json({ error: EXPIRED }, 400);
	const customer = await signInCustomer(ctx, email);
	return json(await createSession(ctx, customer.id));
}

export const accountRoutes = {
	"account/sign-in-link": { public: true, handler: handleSignInLink },
	"account/verify": { public: true, handler: handleVerify },
};
