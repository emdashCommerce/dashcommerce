/**
 * Buyer accounts, storefront side. The plugin owns tokens and sessions; the
 * storefront's /account/verify page is the one place that sets the session
 * cookie, because only page code can (plugin routes cannot set cookies on a
 * stock EmDash).
 *
 * Every call here goes to the store's public origin (`Astro.site`), which is
 * the origin the plugin's own-origin check expects.
 */

/** Must match `ACCOUNT_COOKIE` in `src/accounts/tokens.ts` (a test pins it). */
export const ACCOUNT_COOKIE = "dashcommerce_account";

const API = "/_emdash/api/plugins/dashcommerce";

export interface AccountMe {
	email: string;
	firstName: string | null;
	lastName: string | null;
	acceptsMarketing: boolean;
	accountCreatedAt?: string | null;
	lastSignInAt?: string | null;
	addresses: AccountAddress[];
	defaultShippingAddressId: string | null;
}

export interface AccountAddress {
	id: string;
	firstName: string;
	lastName: string;
	company?: string;
	line1: string;
	line2?: string;
	city: string;
	region: string;
	postalCode: string;
	country: string;
	phone?: string;
}

export function accountCookieOptions(url: URL, expiresAt: string) {
	return {
		httpOnly: true as const,
		sameSite: "lax" as const,
		path: "/" as const,
		secure: url.protocol === "https:",
		expires: new Date(expiresAt),
	};
}

async function post(
	origin: string,
	route: string,
	body: unknown,
	cookie?: string,
): Promise<Response> {
	const headers: Record<string, string> = { "Content-Type": "application/json", Origin: origin };
	if (cookie) headers.Cookie = `${ACCOUNT_COOKIE}=${cookie}`;
	return fetch(`${origin}${API}/${route}`, { method: "POST", headers, body: JSON.stringify(body) });
}

export async function verifySignIn(
	origin: string,
	token: string,
): Promise<{ ok: true; sessionToken: string; expiresAt: string } | { ok: false; message: string }> {
	const fallback = "This sign-in link has expired or was already used.";
	try {
		const res = await post(origin, "account/verify", { token });
		const body = (await res.json().catch(() => ({}))) as {
			sessionToken?: string;
			expiresAt?: string;
			error?: string;
		};
		if (res.ok && body.sessionToken && body.expiresAt) {
			return { ok: true, sessionToken: body.sessionToken, expiresAt: body.expiresAt };
		}
		return { ok: false, message: body.error ?? fallback };
	} catch {
		return { ok: false, message: "We couldn't sign you in just now. Please try again." };
	}
}

/** The signed-in buyer, or null when the cookie is missing, expired or accounts are off. */
export async function fetchAccountMe(
	origin: string,
	cookie: string | undefined,
): Promise<AccountMe | null> {
	if (!cookie) return null;
	try {
		const res = await fetch(`${origin}${API}/account/me`, {
			headers: { Cookie: `${ACCOUNT_COOKIE}=${cookie}` },
		});
		return res.ok ? ((await res.json()) as AccountMe) : null;
	} catch {
		return null;
	}
}

export async function signOutSession(origin: string, cookie: string | undefined): Promise<void> {
	if (!cookie) return;
	await post(origin, "account/sign-out", {}, cookie).catch(() => undefined);
}

export async function accountsEnabledForPage(): Promise<boolean> {
	try {
		const mod = (await import("emdash")) as {
			getPluginSetting?: (pluginId: string, key: string) => Promise<unknown>;
		};
		return (await mod.getPluginSetting?.("dashcommerce", "customerAccountsEnabled")) === true;
	} catch {
		return false;
	}
}
