/**
 * Public subscription self-service routes, auth'd via signed tokens.
 *
 *   GET  /subscriptions/state?token=…       → current state (no Stripe round-trip)
 *   POST /subscriptions/cancel              body: { token, mode: "immediate" | "at_period_end" }
 *   POST /subscriptions/pause               body: { token, resumesAt?: number — unix seconds }
 *   POST /subscriptions/resume              body: { token }
 *   POST /subscriptions/portal              body: { token, returnUrl? } → Stripe Billing Portal URL
 *   POST /subscriptions/new-link            body: { token } — emails a fresh link to the address on file
 *
 * Routes use static paths + query/body params because emdash's plugin
 * route registry does exact-string matching (no `:param` support).
 *
 * The token carries the subscription id + expiry + HMAC. The token
 * travels in emailed URLs, so treat it as public: /subscriptions/state
 * returns only what SubscriptionPortalIsland renders (see
 * toPublicSubscription). stripeSubscriptionId and customerId stay off
 * the wire. Lifecycle POSTs still forward to Stripe; they echo Stripe
 * status only, never Stripe ids.
 *
 * The portal action hands out a Stripe-hosted Billing Portal URL so
 * customers can update cards, download invoices, and manage billing
 * without us rebuilding that UI. The token verifies subscription
 * ownership; the portal session is then pinned to the subscription's
 * Stripe customer id.
 */

import type { PluginContext, RouteContext } from "emdash";
import { isSubscriptionActionRefusedError } from "../payment-provider";
import { sendSubscriptionLink } from "../emails/subscription-link";
import { createBillingPortalSession } from "../stripe/checkout-sessions";
import type { StripeClientOptions } from "../stripe/client";
import { findSubscription } from "../subscriptions/create";
import { cancel, pause, providerCanResume, resume } from "../subscriptions/lifecycle";
import { renewalAmountOf } from "../subscriptions/renewal-amount";
import { verifyToken } from "../subscriptions/tokens";
import type { Customer, Subscription } from "../types";
import { ownSiteUrl } from "../util/site-url";

async function loadStripeClient(ctx: PluginContext): Promise<StripeClientOptions | null> {
	const secret = await ctx.kv.get<string>("settings:stripeSecretKey");
	if (!secret) return null;
	return { secretKey: secret };
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

/**
 * What the token-gated /subscriptions/state endpoint is allowed to
 * return. Matches SubscriptionPortalIsland: status, price, interval,
 * next bill date, cancel-at-period-end. No Stripe or customer ids.
 */
export interface PublicSubscription {
	id: string;
	status: Subscription["status"];
	currency: Subscription["currency"];
	unitAmount: Subscription["unitAmount"];
	/** What each period charges, everything included (tax, shipping). */
	renewalAmount: Subscription["unitAmount"];
	interval: Subscription["interval"];
	intervalCount: number;
	currentPeriodEnd: Subscription["currentPeriodEnd"];
	cancelAtPeriodEnd: boolean;
	/** Gateway that owns the subscription. Unset means Stripe. */
	providerId?: string;
	/** Whether the provider can resume it once cancelled or paused. */
	canResume: boolean;
}

export function toPublicSubscription(sub: Subscription): PublicSubscription {
	return {
		id: sub.id,
		status: sub.status,
		currency: sub.currency,
		unitAmount: sub.unitAmount,
		renewalAmount: renewalAmountOf(sub),
		interval: sub.interval,
		intervalCount: sub.intervalCount,
		currentPeriodEnd: sub.currentPeriodEnd,
		cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
		...(sub.providerId ? { providerId: sub.providerId } : {}),
		canResume: providerCanResume(sub),
	};
}

/**
 * Read the token from `?token=…` (GET) or the JSON body (POST). Older
 * client callers may still send tokens via path segments; we fall back
 * to the last non-action segment for backwards-compat even though the
 * new route names are static.
 */
function extractToken(req: Request, input: { token?: string } | undefined): string | null {
	if (input?.token) return input.token;
	const url = new URL(req.url);
	const qs = url.searchParams.get("token");
	if (qs) return qs;
	return null;
}

async function loadAuthorisedSub(
	ctx: PluginContext,
	token: string | null,
): Promise<{ ok: true; subscription: Subscription } | { ok: false; response: Response }> {
	if (!token) {
		return { ok: false, response: jsonResponse({ error: "Missing token" }, 400) };
	}
	// allowExpired checks an expired link's signature too, so only a genuine
	// expired link is told apart (the page offers a fresh one); it never
	// lets an expired link through.
	const verified = await verifyToken(ctx, token, { allowExpired: true });
	if (!verified.ok || !verified.subscriptionId) {
		const code = verified.reason === "expired" ? "link_expired" : "link_invalid";
		return {
			ok: false,
			response: jsonResponse({ error: `Invalid token: ${verified.reason}`, code }, 401),
		};
	}
	const sub = await findSubscription(ctx, verified.subscriptionId);
	if (!sub) {
		return { ok: false, response: jsonResponse({ error: "Subscription not found" }, 404) };
	}
	return { ok: true, subscription: sub };
}

async function handleState(routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> {
	const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
	const token = extractToken(routeCtx.request, routeCtx.input as { token?: string });
	const loaded = await loadAuthorisedSub(ctx, token);
	if (!loaded.ok) return loaded.response;
	return jsonResponse({ subscription: toPublicSubscription(loaded.subscription) });
}

async function handleCancel(routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> {
	const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
	const input = (routeCtx.input ?? {}) as {
		token?: string;
		mode?: "immediate" | "at_period_end";
	};
	const loaded = await loadAuthorisedSub(ctx, extractToken(routeCtx.request, input));
	if (!loaded.ok) return loaded.response;

	const client = (await loadStripeClient(ctx)) ?? undefined;

	try {
		const updated = await cancel(ctx, {
			subscriptionId: loaded.subscription.id,
			mode: input.mode ?? "at_period_end",
			client,
		});
		return jsonResponse({ status: updated.status });
	} catch (err) {
		// The provider said no (already inactive, can't be reactivated):
		// tell the customer why rather than answer 500.
		if (isSubscriptionActionRefusedError(err)) {
			return jsonResponse({ error: err.message, code: err.code }, 409);
		}
		ctx.log.error("Subscription cancel failed", {
			subscriptionId: loaded.subscription.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return jsonResponse(
			{ error: err instanceof Error ? err.message : "Subscription update failed" },
			500,
		);
	}
}

async function handlePause(routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> {
	const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
	const input = (routeCtx.input ?? {}) as {
		token?: string;
		resumesAt?: number;
	};
	const loaded = await loadAuthorisedSub(ctx, extractToken(routeCtx.request, input));
	if (!loaded.ok) return loaded.response;

	const client = (await loadStripeClient(ctx)) ?? undefined;

	try {
		const updated = await pause(ctx, {
			subscriptionId: loaded.subscription.id,
			...(input.resumesAt !== undefined ? { resumesAt: input.resumesAt } : {}),
			client,
		});
		return jsonResponse({ status: updated.status });
	} catch (err) {
		ctx.log.error("Subscription pause failed", {
			subscriptionId: loaded.subscription.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return jsonResponse(
			{ error: err instanceof Error ? err.message : "Subscription update failed" },
			500,
		);
	}
}

async function handleResume(routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> {
	const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
	const input = (routeCtx.input ?? {}) as { token?: string };
	const loaded = await loadAuthorisedSub(ctx, extractToken(routeCtx.request, input));
	if (!loaded.ok) return loaded.response;

	const client = (await loadStripeClient(ctx)) ?? undefined;

	try {
		const updated = await resume(ctx, {
			subscriptionId: loaded.subscription.id,
			client,
		});
		return jsonResponse({ status: updated.status });
	} catch (err) {
		// The provider said no (already inactive, can't be reactivated):
		// tell the customer why rather than answer 500.
		if (isSubscriptionActionRefusedError(err)) {
			return jsonResponse({ error: err.message, code: err.code }, 409);
		}
		ctx.log.error("Subscription resume failed", {
			subscriptionId: loaded.subscription.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return jsonResponse(
			{ error: err instanceof Error ? err.message : "Subscription update failed" },
			500,
		);
	}
}

/**
 * Hand out a Stripe-hosted Billing Portal URL. Requires the
 * subscription to have been created by a real Stripe customer (i.e.
 * the sub-created webhook found an existing customer row for the
 * shopper's email — see `handleCheckoutSessionCompleted` which
 * stamps `stripeCustomerId` onto the customer via `linkStripeCustomer`).
 *
 * The portal URL is short-lived (~5 min). We build a fresh one per
 * request rather than caching, so a leaked URL can't be replayed.
 */
async function handlePortal(routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> {
	const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
	const input = (routeCtx.input ?? {}) as { token?: string; returnUrl?: string };
	const loaded = await loadAuthorisedSub(ctx, extractToken(routeCtx.request, input));
	if (!loaded.ok) return loaded.response;

	if (loaded.subscription.providerId && loaded.subscription.providerId !== "stripe") {
		return jsonResponse(
			{
				error:
					"This subscription is managed by its payment provider. Use Cancel or Resume here instead.",
			},
			400,
		);
	}

	// Portal requires a Stripe customer id. Resolve via the local
	// customer row the subscription is linked to.
	const customerId = loaded.subscription.customerId;
	if (!customerId) {
		return jsonResponse({ error: "Subscription has no linked customer — cannot open portal" }, 409);
	}
	const row = await (
		ctx.storage as unknown as {
			customers: { get(id: string): Promise<unknown> };
		}
	).customers.get(customerId);
	const customer = row ? ({ ...(row as object), id: customerId } as unknown as Customer) : null;
	if (!customer?.stripeCustomerId) {
		return jsonResponse(
			{
				error:
					"No Stripe customer on file for this subscription. This usually means the subscription was created before the portal feature was enabled.",
			},
			409,
		);
	}

	const client = await loadStripeClient(ctx);
	if (!client) return jsonResponse({ error: "Stripe not configured" }, 500);

	const returnUrl = ownSiteUrl(ctx, input.returnUrl, "/account");

	try {
		const portal = await createBillingPortalSession(
			ctx,
			{ customer: customer.stripeCustomerId, returnUrl },
			client,
			`bp:${loaded.subscription.id}:${Date.now()}`,
		);
		return jsonResponse({ url: portal.url });
	} catch (err) {
		ctx.log.error("Billing portal session create failed", {
			subscriptionId: loaded.subscription.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return jsonResponse(
			{ error: err instanceof Error ? err.message : "Portal session failed" },
			500,
		);
	}
}

/** One fresh link per subscription every five minutes, however often asked. */
const NEW_LINK_COOLDOWN_MS = 5 * 60 * 1000;
const newLinkSentAtKey = (subscriptionId: string) => `state:subNewLinkSentAt:${subscriptionId}`;

/**
 * Email a fresh link to the address on the subscription. Takes the old
 * link, expired or not, but only one with a good signature. Always 200
 * once the signature checks out, so the answer says nothing about whether
 * the subscription has an email address or a link went out just now.
 */
async function handleNewLink(routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> {
	const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
	const token = extractToken(routeCtx.request, routeCtx.input as { token?: string });
	if (!token) return jsonResponse({ error: "Missing token" }, 400);

	const verified = await verifyToken(ctx, token, { allowExpired: true });
	const sub = verified.subscriptionId ? await findSubscription(ctx, verified.subscriptionId) : null;
	if (!sub) {
		return jsonResponse(
			{
				error: `Invalid token: ${verified.reason ?? "unknown subscription"}`,
				code: "link_invalid",
			},
			401,
		);
	}

	const key = newLinkSentAtKey(sub.id);
	const last = Date.parse((await ctx.kv.get<string>(key)) ?? "");
	if (!(Number.isFinite(last) && Date.now() - last < NEW_LINK_COOLDOWN_MS)) {
		if (await sendSubscriptionLink(ctx, sub)) {
			await ctx.kv.set(key, new Date().toISOString());
		}
	}
	return jsonResponse({ sent: true });
}

export const subscriptionsPublicRoutes = {
	"subscriptions/state": { public: true, handler: handleState },
	"subscriptions/cancel": { public: true, handler: handleCancel },
	"subscriptions/pause": { public: true, handler: handlePause },
	"subscriptions/resume": { public: true, handler: handleResume },
	"subscriptions/portal": { public: true, handler: handlePortal },
	"subscriptions/new-link": { public: true, handler: handleNewLink },
};
