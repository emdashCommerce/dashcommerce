/**
 * Server-only loaders for storefront text overrides.
 *
 * Keep this out of islands. `import("emdash")` would otherwise land in the
 * browser bundle and fail the Astro build (`astro:content` is server-only).
 */

import type { ShopSettingReader } from "./currency";
import {
	createT,
	parseStorefrontText,
	type StorefrontTextMap,
	type StorefrontTextVars,
} from "./storefront-text";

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

let astroCache: { at: number; value: StorefrontTextMap } | null = null;
const ASTRO_CACHE_MS = 5_000;

export function clearStorefrontTextCache(): void {
	astroCache = null;
}

/**
 * Override map from plugin settings (not merged with defaults). Empty when
 * unset. Cached for a few seconds so a page of components does not each
 * hit KV; tests that pass `readSetting` skip the cache.
 */
export async function loadStorefrontTextOverrides(
	readSetting: ShopSettingReader = readShopSetting,
): Promise<StorefrontTextMap> {
	if (readSetting !== readShopSetting) {
		return parseStorefrontText(await readSetting("storefrontText"));
	}
	const now = Date.now();
	if (astroCache && now - astroCache.at < ASTRO_CACHE_MS) return astroCache.value;
	const value = parseStorefrontText(await readSetting("storefrontText"));
	astroCache = { at: now, value };
	return value;
}

export async function storefrontT(
	readSetting?: ShopSettingReader,
): Promise<(key: string, vars?: StorefrontTextVars) => string> {
	const overrides = await loadStorefrontTextOverrides(readSetting);
	return createT(overrides);
}
