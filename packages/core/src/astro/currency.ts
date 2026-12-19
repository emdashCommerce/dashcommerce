/**
 * The shopper's currency, for server-rendered pages.
 *
 * Cart responses set the `dashcommerce_currency` cookie to the cart's
 * currency. Pages read it here and pass it to `ProductDetails`,
 * `ProductCard` and `ProductGrid` (their `currency` prop), so a shopper who
 * switched to KES sees KES prices, matching the cart. Returns `undefined`
 * before the first cart response; the components then fall back to the
 * product's first price, as before. `shopperCurrency` fills that gap with
 * the currency a new cart would start in: the visitor's country's starting
 * currency when the shop maps one, otherwise the shop's default.
 *
 * Pages vary by this cookie, so a page cache must too; before a shopper has
 * a cart they also vary by country (`CF-IPCountry`) when the shop maps
 * countries to currencies.
 */

import { startingCurrencyFor } from "./starting-currency";

export const STOREFRONT_CURRENCY_COOKIE = "dashcommerce_currency";

/** Accepts Astro's `Astro.cookies`, or anything with the same `get`. */
export function storefrontCurrency(cookies: {
	get(name: string): { value: string } | undefined;
}): string | undefined {
	const raw = cookies.get(STOREFRONT_CURRENCY_COOKIE)?.value;
	if (!raw) return undefined;
	// A hand-edited cookie can hold a malformed escape; treat it as unset.
	try {
		return currencyCode(decodeURIComponent(raw));
	} catch {
		return undefined;
	}
}

function currencyCode(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const code = value.trim().toUpperCase();
	return /^[A-Z]{3}$/.test(code) ? code : undefined;
}

/** Reads one of DashCommerce's settings; undefined when it can't. */
export type ShopSettingReader = (key: string) => Promise<unknown>;

const readShopSetting: ShopSettingReader = async (key) => {
	try {
		const mod = (await import("emdash")) as {
			getPluginSetting?: (pluginId: string, key: string) => Promise<unknown>;
		};
		return await mod.getPluginSetting?.("dashcommerce", key);
	} catch {
		return undefined;
	}
};

/**
 * The currency to show prices in: the cart's (from the cookie), or, before
 * the shopper has a cart, the currency their cart will start in (the
 * starting currency for the request's country, else the shop's default).
 * Pages call it as `shopperCurrency(Astro.cookies, Astro.request)`. Without this a first visit showed each product's first listed
 * price (often USD) while the header's currency picker said KES.
 * Returns undefined when neither is known (the sandboxed edition, say), so
 * components fall back to the product's first price as before.
 */
export async function shopperCurrency(
	cookies: { get(name: string): { value: string } | undefined },
	requestOrReader?: Request | ShopSettingReader,
	maybeRequest?: Request,
): Promise<string | undefined> {
	// Pages pass `Astro.request`; tests pass a settings reader (and request).
	const readSetting = typeof requestOrReader === "function" ? requestOrReader : readShopSetting;
	const request = typeof requestOrReader === "function" ? maybeRequest : requestOrReader;
	const fromCart = storefrontCurrency(cookies);
	if (fromCart) return fromCart;
	const fallback = currencyCode(await readSetting("defaultCurrency"));
	if (!fallback) return undefined;
	const read = (key: string) =>
		key === "defaultCurrency" ? Promise.resolve(fallback) : readSetting(key);
	return currencyCode(await startingCurrencyFor(request, read));
}
