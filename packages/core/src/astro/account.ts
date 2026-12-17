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

/**
 * The store's public origin: EmDash's configured site URL read at run time,
 * else the build-time `site`, else the request. Behind a proxy the request
 * URL is the internal address, and a build-once image has a placeholder
 * `site`, so neither is used while a configured one exists.
 */
export async function storeOrigin(
	locals: unknown,
	site: URL | undefined,
	url: URL,
): Promise<string> {
	try {
		const mod = (await import("emdash/plugin-utils")) as {
			getConfiguredSiteOrigin?: (l: unknown) => string | undefined;
		};
		const configured = mod.getConfiguredSiteOrigin?.(locals);
		if (configured) return new URL(configured).origin;
	} catch {
		// Older EmDash without plugin-utils: fall through.
	}
	// EmDash before 1.8 has no getConfiguredSiteOrigin, so read the same sources it does.
	const env = typeof process !== "undefined" ? process.env : {};
	return configuredOrigin(locals, env) ?? (site ?? url).origin;
}

/** The operator-set origin, as EmDash 1.8 finds it: `config.siteUrl`, then `EMDASH_SITE_URL` or `SITE_URL`. */
export function configuredOrigin(
	locals: unknown,
	env: Record<string, string | undefined>,
): string | undefined {
	const config = (locals as { emdash?: { config?: { siteUrl?: unknown } } } | null)?.emdash?.config;
	for (const value of [config?.siteUrl, env.EMDASH_SITE_URL, env.SITE_URL]) {
		if (typeof value !== "string" || !URL.canParse(value)) continue;
		const parsed = new URL(value);
		if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.origin;
	}
	return undefined;
}

/**
 * EmDash turns off Astro's own form-origin check, so the sign-in and
 * sign-out pages check it: only a form posted from this store counts.
 */
export function isOwnOriginPost(request: Request, origin: string): boolean {
	return request.headers.get("origin") === origin;
}

export function accountCookieOptions(origin: string, expiresAt: string) {
	return {
		httpOnly: true as const,
		sameSite: "lax" as const,
		path: "/" as const,
		secure: new URL(origin).protocol === "https:",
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
		// The plugin's own wording only for a used-up link; anything else
		// (setting off, origin refused) gets the plain retry message.
		if (res.status === 400) return { ok: false, message: body.error ?? fallback };
		return { ok: false, message: "We couldn't sign you in just now. Please try again." };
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
