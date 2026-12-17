/**
 * Buyer sign-in tokens and sessions. A sign-in token lives in KV for 15
 * minutes and works once; a session is a `customer_sessions` row keyed by
 * the hash of the cookie value.
 */

import type { PluginContext, StorageCollection } from "emdash";
import type { Customer, CustomerSession } from "../types";
import { randomId } from "../util/ids";
import { versionedKv } from "../util/versioned-kv";
import { ACCOUNT_COOKIE, SESSION_TTL_MS, hashToken, newToken, normalizeEmail } from "./tokens";

type Stores = {
	customers: StorageCollection<Customer>;
	customer_sessions: StorageCollection<CustomerSession>;
};
const stores = (ctx: PluginContext) => ctx.storage as unknown as Stores;

/** The email a sign-in token was issued for, or null if unknown, expired or used. Removes it either way. */
export async function consumeSignInToken(
	ctx: PluginContext,
	token: string,
): Promise<string | null> {
	if (!token) return null;
	const key = `state:signIn:${await hashToken(token)}`;
	type Entry = { email: string; expiresAt: string };
	let entry: Entry | null;
	const kv = versionedKv(ctx.kv);
	if (typeof kv.getVersioned === "function" && typeof kv.compareAndDelete === "function") {
		const versioned = await kv.getVersioned<Entry>(key);
		if (!versioned) return null;
		// Only the caller whose delete applies may use it, so two clicks make one session.
		if (!(await kv.compareAndDelete(key, versioned.revision)).applied) return null;
		entry = versioned.value;
	} else {
		// shortcut: EmDash before getVersioned has no conditional delete; two simultaneous clicks could both pass.
		entry = await ctx.kv.get<Entry>(key);
		await ctx.kv.delete(key);
	}
	if (!entry || !(Date.parse(entry.expiresAt) > Date.now())) return null;
	return normalizeEmail(entry.email);
}

async function findByEmail(ctx: PluginContext, email: string): Promise<Customer | null> {
	const res = await stores(ctx).customers.query({ where: { email }, limit: 1 });
	const row = res.items[0];
	return row ? { ...(row.data as Customer), id: row.id } : null;
}

/** Finds or creates the buyer's customer record and stamps the sign-in. */
export async function signInCustomer(ctx: PluginContext, email: string): Promise<Customer> {
	const now = new Date().toISOString();
	let customer = await findByEmail(ctx, email);
	if (!customer) {
		const fresh: Customer = {
			id: randomId(),
			email,
			ordersCount: 0,
			totalSpent: {},
			acceptsMarketing: false,
			createdAt: now,
			updatedAt: now,
		};
		try {
			await stores(ctx).customers.put(fresh.id, fresh);
			customer = fresh;
		} catch (err) {
			// A checkout created the same email meanwhile: use that record.
			customer = await findByEmail(ctx, email);
			if (!customer) throw err;
		}
	}
	const updated: Customer = {
		...customer,
		accountCreatedAt: customer.accountCreatedAt ?? now,
		lastSignInAt: now,
		updatedAt: now,
	};
	await stores(ctx).customers.put(updated.id, updated);
	return updated;
}

export async function createSession(
	ctx: PluginContext,
	customerId: string,
): Promise<{ sessionToken: string; expiresAt: string }> {
	const sessionToken = newToken();
	const id = await hashToken(sessionToken);
	const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
	await stores(ctx).customer_sessions.put(id, {
		id,
		customerId,
		createdAt: new Date().toISOString(),
		expiresAt,
	});
	return { sessionToken, expiresAt };
}

function cookieToken(request: Request): string | null {
	const header = request.headers.get("cookie") ?? "";
	for (const part of header.split(";")) {
		const [name, ...rest] = part.trim().split("=");
		if (name === ACCOUNT_COOKIE) return decodeURIComponent(rest.join("="));
	}
	return null;
}

export async function readSession(
	ctx: PluginContext,
	request: Request,
): Promise<{ session: CustomerSession; customer: Customer } | null> {
	const token = cookieToken(request);
	if (!token) return null;
	const id = await hashToken(token);
	const session = await stores(ctx).customer_sessions.get(id);
	if (!session) return null;
	if (!(Date.parse(session.expiresAt) > Date.now())) {
		await stores(ctx).customer_sessions.delete(id);
		return null;
	}
	const customer = await stores(ctx).customers.get(session.customerId);
	if (!customer) return null;
	return { session: { ...session, id }, customer: { ...customer, id: session.customerId } };
}

export async function deleteSession(ctx: PluginContext, request: Request): Promise<void> {
	const token = cookieToken(request);
	if (token) await stores(ctx).customer_sessions.delete(await hashToken(token));
}
