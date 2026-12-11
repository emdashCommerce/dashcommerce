/**
 * The shopper's currency, for server-rendered pages.
 *
 * Cart responses set the `dashcommerce_currency` cookie to the cart's
 * currency. Pages read it here and pass it to `ProductDetails`,
 * `ProductCard` and `ProductGrid` (their `currency` prop), so a shopper who
 * switched to KES sees KES prices, matching the cart. Returns `undefined`
 * before the first cart response; the components then fall back to the
 * product's first price, as before. `shopperCurrency` fills that gap with
 * the shop's default currency, which a new cart starts in.
 *
 * Pages vary by this cookie, so a page cache must too.
 */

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
 * the shopper has a cart, the shop's default currency, which their cart will
 * start in. Without this a first visit showed each product's first listed
 * price (often USD) while the header's currency picker said KES.
 * Returns undefined when neither is known (the sandboxed edition, say), so
 * components fall back to the product's first price as before.
 */
export async function shopperCurrency(
	cookies: { get(name: string): { value: string } | undefined },
	readSetting: ShopSettingReader = readShopSetting,
): Promise<string | undefined> {
	return storefrontCurrency(cookies) ?? currencyCode(await readSetting("defaultCurrency"));
}
