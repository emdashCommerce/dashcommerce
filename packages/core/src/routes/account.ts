/**
 * Buyer accounts. Every route here is public (buyers are not EmDash users)
 * and checks its own guard: the store must have accounts on, a POST must
 * come from the store's own origin, and account data needs a session.
 *
 * Plugin routes never set the session cookie; the storefront's
 * /account/verify page does (see `astro/account.ts`).
 */

import type { PluginContext, RouteContext, StorageCollection } from "emdash";
import { versionedKv } from "../util/versioned-kv";
import {
	accountsEnabled,
	hashToken,
	newToken,
	normalizeEmail,
	SIGN_IN_TTL_MS,
} from "../accounts/tokens";
import {
	consumeSignInToken,
	createSession,
	deleteSession,
	readSession,
	signInCustomer,
} from "../accounts/sessions";
import { issueDownloadToken } from "../downloads/tokens";
import { sendSignInLink } from "../emails/sign-in-link";
import { orderItemFromStorage } from "../orders/order-item-storage";
import { createBillingPortalSession } from "../stripe/checkout-sessions";
import type {
	Customer,
	CustomerAddress,
	CustomerSession,
	DownloadGrant,
	Order,
	OrderItem,
	Subscription,
} from "../types";
import { toPublicOrder, toPublicOrderItem } from "./orders-public";
import { ACCOUNT_LINK_TTL_MS, subscriptionManageUrl } from "../subscriptions/tokens";
import { toPublicSubscription } from "./subscriptions-public";
import { isValidCountryCode } from "../astro/countries";
import type { Address, CountryCode } from "../types";
import { randomId } from "../util/ids";
import { getPublicSiteUrl } from "../util/site-url";

const EMAIL_COOLDOWN_MS = 60_000;
const IP_LIMIT_PER_HOUR = 10;
let warnedNoIp = false;
/** Stops the store being used to mail strangers in bulk. A flood can fill it; existing sessions still work. */
const STORE_LIMIT_PER_HOUR = 1000;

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

/**
 * Reserves one use of `key` with a conditional write, so two requests at the
 * same moment can't both pass. `allow` sees the current value and returns
 * the value to store, or null to refuse. Losing the race refuses.
 */
async function reserve(
	ctx: PluginContext,
	key: string,
	allow: (current: unknown) => unknown | null,
	retries = 5,
): Promise<boolean> {
	const kv = ctx.kv;
	const cas = versionedKv(kv);
	if (typeof cas.getVersioned !== "function" || typeof cas.compareAndSet !== "function") {
		// shortcut: hosts without conditional KV writes (pre-1.x EmDash) read then write; a burst can overshoot.
		const nextValue = allow(await kv.get<unknown>(key));
		if (nextValue === null) return false;
		await kv.set(key, nextValue);
		return true;
	}
	// A lost race re-reads and tries again, so a busy counter never refuses
	// someone who is under the limit. `retries: 0` makes losing the race a refusal.
	for (let attempt = 0; attempt <= retries; attempt++) {
		const current = await cas.getVersioned<unknown>(key);
		const nextValue = allow(current?.value ?? null);
		if (nextValue === null) return false;
		if ((await cas.compareAndSet(key, current?.revision ?? null, nextValue)).applied) return true;
	}
	return false;
}

const countUpTo = (limit: number) => (current: unknown) => {
	const count = (typeof current === "number" ? current : 0) + 1;
	return count <= limit ? count : null;
};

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

	const hour = new Date().toISOString().slice(0, 13);
	const ip = routeCtx.requestMeta?.ip;
	if (ip) {
		if (!(await reserve(ctx, `state:signInIp:${ip}:${hour}`, countUpTo(IP_LIMIT_PER_HOUR))))
			return sent;
	} else if (!warnedNoIp) {
		// Off Cloudflare, EmDash only knows the client IP when told which proxy
		// header to trust. Without it the per-email cooldown and store cap still apply.
		warnedNoIp = true;
		ctx.log.warn(
			"Sign-in links: no client IP, so the per-IP limit is off. Set EMDASH_TRUSTED_PROXY_HEADERS to your proxy's client-IP header.",
		);
	}
	if (!(await reserve(ctx, `state:signInAll:${hour}`, countUpTo(STORE_LIMIT_PER_HOUR)))) {
		ctx.log.warn("Sign-in links refused: the store sent its hourly maximum", {
			limit: STORE_LIMIT_PER_HOUR,
		});
		return sent;
	}
	const now = Date.now();
	const cooledDown = await reserve(
		ctx,
		`state:signInSentAt:${email}`,
		(current) => {
			const last = typeof current === "string" ? Date.parse(current) : Number.NaN;
			return Number.isFinite(last) && now - last < EMAIL_COOLDOWN_MS
				? null
				: new Date(now).toISOString();
		},
		0,
	);
	if (!cooledDown) return sent;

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

export interface Me {
	customer: Customer;
	session: CustomerSession;
}

type AccountHandler = (routeCtx: RouteContext, ctx: PluginContext, me: Me) => Promise<Response>;

/**
 * Wraps a route that needs a signed-in buyer: 404 while accounts are off,
 * 403 for a POST from another origin, 401 without a live session.
 */
export function withAccount(handler: AccountHandler, opts: { post?: boolean } = {}) {
	return async (routeCtx: RouteContext, _ctx?: PluginContext): Promise<Response> => {
		const ctx = pluginCtx(routeCtx, _ctx);
		if (!(await accountsEnabled(ctx))) return json({ error: "Not found" }, 404);
		if (opts.post && !isSameOrigin(ctx, routeCtx.request))
			return json({ error: "Bad origin" }, 403);
		const me = await readSession(ctx, routeCtx.request);
		if (!me) return json({ error: "Not signed in" }, 401);
		return handler(routeCtx, ctx, me);
	};
}

export function storeOf<T>(ctx: PluginContext, name: string): StorageCollection<T> {
	return (ctx.storage as unknown as Record<string, StorageCollection<T>>)[
		name
	] as StorageCollection<T>;
}

async function addressesOf(ctx: PluginContext, customerId: string): Promise<CustomerAddress[]> {
	const res = await storeOf<CustomerAddress>(ctx, "customer_addresses").query({
		where: { customerId },
		limit: 50,
	});
	return res.items.map((r) => ({ ...(r.data as CustomerAddress), id: r.id }));
}

const handleMe = withAccount(async (_r, ctx, { customer }) =>
	json({
		email: customer.email,
		firstName: customer.firstName ?? null,
		lastName: customer.lastName ?? null,
		acceptsMarketing: customer.acceptsMarketing,
		accountCreatedAt: customer.accountCreatedAt ?? null,
		lastSignInAt: customer.lastSignInAt ?? null,
		addresses: await addressesOf(ctx, customer.id),
		defaultShippingAddressId: customer.defaultShippingAddressId ?? null,
	}),
);

const name = (v: unknown): string | undefined =>
	typeof v === "string" && v.trim() ? v.trim().slice(0, 100) : undefined;

const handleProfile = withAccount(
	async (routeCtx, ctx, { customer }) => {
		const input = (routeCtx.input ?? {}) as Record<string, unknown>;
		const next: Customer = { ...customer, updatedAt: new Date().toISOString() };
		if ("firstName" in input) next.firstName = name(input.firstName);
		if ("lastName" in input) next.lastName = name(input.lastName);
		if (typeof input.acceptsMarketing === "boolean") next.acceptsMarketing = input.acceptsMarketing;
		await storeOf<Customer>(ctx, "customers").put(customer.id, next);
		return json({ ok: true });
	},
	{ post: true },
);

const handleSignOut = withAccount(
	async (routeCtx, ctx) => {
		await deleteSession(ctx, routeCtx.request);
		return json({ ok: true });
	},
	{ post: true },
);

const queryParam = (request: Request, name: string): string | null =>
	new URL(request.url).searchParams.get(name);

const handleOrders = withAccount(async (routeCtx, ctx, { customer }) => {
	const cursor = queryParam(routeCtx.request, "cursor") ?? undefined;
	const res = await storeOf<Order>(ctx, "orders").query({
		where: { customerId: customer.id },
		orderBy: { createdAt: "desc" },
		limit: 20,
		...(cursor ? { cursor } : {}),
	});
	return json({
		items: res.items.map((r) => {
			const o = { ...(r.data as Order), id: r.id };
			return { ...toPublicOrder(o), createdAt: o.createdAt };
		}),
		cursor: res.cursor ?? null,
		hasMore: res.hasMore,
	});
});

const handleOrder = withAccount(async (routeCtx, ctx, { customer }) => {
	const id = queryParam(routeCtx.request, "id") ?? "";
	const row = id ? await storeOf<Order>(ctx, "orders").get(id) : null;
	// Someone else's order answers exactly like a missing one.
	if (!row || row.customerId !== customer.id) return json({ error: "Not found" }, 404);
	const order = { ...row, id };
	const items = (
		await storeOf<OrderItem>(ctx, "order_items").query({ where: { orderId: id }, limit: 100 })
	).items.map((r) => toPublicOrderItem(orderItemFromStorage(r.id, r.data as OrderItem)));
	return json({ order: { ...toPublicOrder(order), createdAt: order.createdAt }, items });
});

const handleDownloads = withAccount(async (_r, ctx, { customer }) => {
	const res = await storeOf<DownloadGrant>(ctx, "download_grants").query({
		where: { customerEmail: customer.email },
		limit: 100,
	});
	const now = Date.now();
	const items = [];
	for (const r of res.items) {
		const grant = { ...(r.data as DownloadGrant), id: r.id };
		const usesLeft = grant.maxUses - grant.usesCount;
		if (usesLeft <= 0 || !(Date.parse(grant.expiresAt) > now)) continue;
		const product = await ctx.content?.get("products", grant.productId);
		const token = await issueDownloadToken(ctx, { grantId: grant.id, fileIndex: grant.fileIndex });
		items.push({
			productTitle: String(
				(product?.data as { title?: unknown } | undefined)?.title ?? grant.fileName,
			),
			fileName: grant.fileName,
			url: ctx.url(
				`/_emdash/api/plugins/${ctx.plugin.id}/downloads/serve?token=${encodeURIComponent(token)}`,
			),
			usesLeft,
			expiresAt: grant.expiresAt,
		});
	}
	return json({ items });
});

const handleSubscriptions = withAccount(async (_r, ctx, { customer }) => {
	const res = await storeOf<Subscription>(ctx, "subscriptions").query({
		where: { customerId: customer.id },
		limit: 100,
	});
	const items = await Promise.all(
		res.items.map(async (r) => {
			const sub = { ...(r.data as Subscription), id: r.id };
			// The route already limits rows to the signed-in customer, so each
			// link only ever opens that customer's own subscription.
			const manageUrl =
				sub.status === "canceled"
					? null
					: await subscriptionManageUrl(ctx, sub, { ttlMs: ACCOUNT_LINK_TTL_MS });
			return { ...toPublicSubscription(sub), manageUrl };
		}),
	);
	return json({ items });
});

const handlePortal = withAccount(
	async (_r, ctx, { customer }) => {
		// The Stripe customer always comes from the session, never from input.
		if (!customer.stripeCustomerId) return json({ error: "No billing account yet" }, 409);
		const secretKey = await ctx.kv.get<string>("settings:stripeSecretKey");
		if (!secretKey) return json({ error: "Billing is not set up" }, 409);
		try {
			const portal = await createBillingPortalSession(
				ctx,
				{
					customer: customer.stripeCustomerId,
					returnUrl: `${getPublicSiteUrl(ctx).replace(/\/$/, "")}/account`,
				},
				{ secretKey },
				`bp:account:${customer.id}:${Date.now()}`,
			);
			return json({ url: portal.url });
		} catch (err) {
			ctx.log.error("Billing portal session create failed (account)", {
				customerId: customer.id,
				error: err instanceof Error ? err.message : String(err),
			});
			return json({ error: "Could not open billing right now" }, 502);
		}
	},
	{ post: true },
);

const MAX_ADDRESSES = 10;

const field = (v: unknown, required: boolean): string | null | undefined => {
	const t = typeof v === "string" ? v.trim().slice(0, 200) : "";
	if (t) return t;
	return required ? null : undefined;
};

/** The address with every field trimmed, or null when a required one is missing. */
function cleanAddress(raw: unknown): Address | null {
	if (!raw || typeof raw !== "object") return null;
	const a = raw as Record<string, unknown>;
	const firstName = field(a.firstName, true);
	const lastName = field(a.lastName, true);
	const line1 = field(a.line1, true);
	const city = field(a.city, true);
	const country = typeof a.country === "string" ? a.country.trim().toUpperCase() : "";
	if (!firstName || !lastName || !line1 || !city || !isValidCountryCode(country)) return null;
	const optional = (k: string) => {
		const v = field(a[k], false);
		return v ? { [k]: v } : {};
	};
	return {
		firstName,
		lastName,
		line1,
		city,
		region: field(a.region, false) ?? "",
		postalCode: field(a.postalCode, false) ?? "",
		country: country as CountryCode,
		...optional("company"),
		...optional("line2"),
		...optional("phone"),
	};
}

const handleSaveAddress = withAccount(
	async (routeCtx, ctx, { customer }) => {
		const input = (routeCtx.input ?? {}) as {
			id?: unknown;
			address?: unknown;
			makeDefault?: unknown;
		};
		const address = cleanAddress(input.address);
		if (!address) return json({ error: "Please fill in name, street, city and country." }, 400);
		const store = storeOf<CustomerAddress>(ctx, "customer_addresses");
		let id: string;
		if (typeof input.id === "string" && input.id) {
			const existing = await store.get(input.id);
			if (!existing || existing.customerId !== customer.id)
				return json({ error: "Not found" }, 404);
			id = input.id;
		} else {
			if ((await store.count({ customerId: customer.id })) >= MAX_ADDRESSES) {
				return json({ error: `You can save up to ${MAX_ADDRESSES} addresses` }, 400);
			}
			id = randomId();
		}
		const saved: CustomerAddress = { ...address, id, customerId: customer.id };
		await store.put(id, saved);
		if (input.makeDefault === true && customer.defaultShippingAddressId !== id) {
			await storeOf<Customer>(ctx, "customers").put(customer.id, {
				...customer,
				defaultShippingAddressId: id,
				updatedAt: new Date().toISOString(),
			});
		}
		return json({ address: saved });
	},
	{ post: true },
);

const handleDeleteAddress = withAccount(
	async (routeCtx, ctx, { customer }) => {
		const id = (routeCtx.input as { id?: unknown } | undefined)?.id;
		const store = storeOf<CustomerAddress>(ctx, "customer_addresses");
		const existing = typeof id === "string" && id ? await store.get(id) : null;
		if (!existing || existing.customerId !== customer.id) return json({ error: "Not found" }, 404);
		await store.delete(id as string);
		if (customer.defaultShippingAddressId === id) {
			const { defaultShippingAddressId: _gone, ...rest } = customer;
			await storeOf<Customer>(ctx, "customers").put(customer.id, {
				...rest,
				updatedAt: new Date().toISOString(),
			});
		}
		return json({ ok: true });
	},
	{ post: true },
);

export const accountRoutes = {
	"account/sign-in-link": { public: true, handler: handleSignInLink },
	"account/verify": { public: true, handler: handleVerify },
	"account/me": { public: true, handler: handleMe },
	"account/profile": { public: true, handler: handleProfile },
	"account/sign-out": { public: true, handler: handleSignOut },
	"account/orders": { public: true, handler: handleOrders },
	"account/order": { public: true, handler: handleOrder },
	"account/downloads": { public: true, handler: handleDownloads },
	"account/subscriptions": { public: true, handler: handleSubscriptions },
	"account/portal": { public: true, handler: handlePortal },
	"account/addresses": { public: true, handler: handleSaveAddress },
	"account/addresses/delete": { public: true, handler: handleDeleteAddress },
};
