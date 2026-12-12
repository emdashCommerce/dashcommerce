/**
 * The currency a new visitor starts in.
 *
 * A shop can map visitors' countries to currencies it has enabled
 * (`settings:currencyByCountry`, for example `{ KE: "KES" }`). A new cart,
 * and pages before the shopper has a cart, start in the mapped currency;
 * everyone else starts in the shop's default currency. An existing cart
 * never changes currency.
 *
 * The country comes from Cloudflare (`request.cf.country`, or the
 * `CF-IPCountry` header Cloudflare adds). Elsewhere a proxy can set that
 * header; without it every visitor gets the default currency.
 *
 * Lives under `src/astro` because that folder ships as source: the cart
 * routes and server-rendered pages both use it.
 */

/** Cloudflare's codes for an unknown country and for Tor. */
const NOT_A_COUNTRY = new Set(["XX", "T1"]);

function countryCode(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const code = value.trim().toUpperCase();
	if (!/^[A-Z]{2}$/.test(code) || NOT_A_COUNTRY.has(code)) return undefined;
	return code;
}

/** The visitor's ISO-2 country from Cloudflare, or undefined when unknown. */
export function visitorCountry(request: Request | undefined): string | undefined {
	if (!request) return undefined;
	const cf = (request as Request & { cf?: { country?: unknown } }).cf;
	return countryCode(cf?.country) ?? countryCode(request.headers.get("cf-ipcountry"));
}

/**
 * The mapped currency for `country` when the shop still has it enabled,
 * otherwise `fallback` (the shop's default currency).
 */
export function startingCurrency(input: {
	country: string | undefined;
	map: Record<string, string> | null | undefined;
	enabled: readonly string[] | null | undefined;
	fallback: string;
}): string {
	const { country, map, enabled, fallback } = input;
	if (!country || !map) return fallback;
	const mapped = map[country];
	if (typeof mapped !== "string") return fallback;
	const code = mapped.toUpperCase();
	return enabled?.includes(code) ? code : fallback;
}

/**
 * `startingCurrency` for a request, reading the shop's settings through
 * `read` only as far as needed: no country or no mapping costs no more
 * reads than the default currency itself.
 */
export async function startingCurrencyFor(
	request: Request | undefined,
	read: (key: "defaultCurrency" | "currencyByCountry" | "enabledCurrencies") => Promise<unknown>,
	fallbackWhenUnset = "USD",
): Promise<string> {
	const configured = await read("defaultCurrency");
	const fallback = typeof configured === "string" && configured ? configured : fallbackWhenUnset;
	const country = visitorCountry(request);
	if (!country) return fallback;
	const map = await read("currencyByCountry");
	if (!map || typeof map !== "object" || !(country in map)) return fallback;
	const enabled = await read("enabledCurrencies");
	return startingCurrency({
		country,
		map: map as Record<string, string>,
		enabled: Array.isArray(enabled) ? (enabled as string[]) : [],
		fallback,
	});
}
