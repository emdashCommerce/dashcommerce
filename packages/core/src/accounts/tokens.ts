/**
 * Buyer accounts: the token helpers shared by sign-in links and sessions.
 * Tokens are random; only their SHA-256 hash is ever stored.
 */

import type { PluginContext } from "emdash";

export const SIGN_IN_TTL_MS = 15 * 60_000;
export const SESSION_TTL_MS = 30 * 24 * 3_600_000;
export const ACCOUNT_COOKIE = "dashcommerce_account";

/** 32 random bytes, base64url (43 characters). */
export function newToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function hashToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function normalizeEmail(email: string): string {
	return email.trim().toLowerCase();
}

export async function accountsEnabled(ctx: PluginContext): Promise<boolean> {
	return (await ctx.kv.get<unknown>("settings:customerAccountsEnabled")) === true;
}
