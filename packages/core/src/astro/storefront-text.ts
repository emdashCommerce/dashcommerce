/**
 * Storefront text helper.
 *
 * `t(key, overrides, vars)` returns the merchant override, else the
 * English default, else the key. `{name}` placeholders are replaced from
 * `vars`. Islands import this module (defaults ship in the client bundle)
 * and receive only the override map from the server.
 */

import type { ShopSettingReader } from "./currency";
import {
	STOREFRONT_TEXT_DEFAULTS,
	STOREFRONT_TEXT_KEYS,
	STOREFRONT_TEXT_MAX_KEYS,
	STOREFRONT_TEXT_MAX_VALUE_LENGTH,
} from "./storefront-text-registry";

export type StorefrontTextMap = Record<string, string>;
export type StorefrontTextVars = Record<string, string | number>;

export {
	STOREFRONT_TEXT_DEFAULTS,
	STOREFRONT_TEXT_GROUPS,
	STOREFRONT_TEXT_KEYS,
	STOREFRONT_TEXT_MAX_KEYS,
	STOREFRONT_TEXT_MAX_VALUE_LENGTH,
	type StorefrontTextEntry,
	type StorefrontTextGroup,
} from "./storefront-text-registry";

const PLACEHOLDER = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

export function interpolate(template: string, vars?: StorefrontTextVars): string {
	if (!vars) return template;
	return template.replace(PLACEHOLDER, (match, name: string) => {
		const value = vars[name];
		return value === undefined ? match : String(value);
	});
}

export function t(
	key: string,
	overrides?: StorefrontTextMap | null,
	vars?: StorefrontTextVars,
): string {
	let raw: string;
	if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) {
		const value = overrides[key];
		raw = typeof value === "string" ? value : (STOREFRONT_TEXT_DEFAULTS[key] ?? key);
	} else {
		raw = STOREFRONT_TEXT_DEFAULTS[key] ?? key;
	}
	return interpolate(raw, vars);
}

export function createT(overrides?: StorefrontTextMap | null): (
	key: string,
	vars?: StorefrontTextVars,
) => string {
	return (key, vars) => t(key, overrides, vars);
}

/**
 * Keep only known keys and string values. Unknown keys are dropped so a
 * future registry shrink cannot poison the storefront with stale junk.
 */
export function parseStorefrontText(value: unknown): StorefrontTextMap {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const out: StorefrontTextMap = {};
	for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
		if (!STOREFRONT_TEXT_KEYS.has(key)) continue;
		if (typeof raw !== "string") continue;
		out[key] = raw.length > STOREFRONT_TEXT_MAX_VALUE_LENGTH
			? raw.slice(0, STOREFRONT_TEXT_MAX_VALUE_LENGTH)
			: raw;
	}
	return out;
}

/** Strict check used by settings POST. */
export function validateStorefrontText(value: unknown): { ok: true; value: StorefrontTextMap } | { ok: false; error: string } {
	if (value === null || value === undefined) return { ok: true, value: {} };
	if (typeof value !== "object" || Array.isArray(value)) {
		return { ok: false, error: "storefrontText must be an object of string keys to strings" };
	}
	const entries = Object.entries(value as Record<string, unknown>);
	if (entries.length > STOREFRONT_TEXT_MAX_KEYS) {
		return { ok: false, error: `storefrontText has too many keys (max ${STOREFRONT_TEXT_MAX_KEYS})` };
	}
	const out: StorefrontTextMap = {};
	for (const [key, raw] of entries) {
		if (!STOREFRONT_TEXT_KEYS.has(key)) {
			return { ok: false, error: `storefrontText has unknown key "${key}"` };
		}
		if (typeof raw !== "string") {
			return { ok: false, error: `storefrontText.${key} must be a string` };
		}
		if (raw.length > STOREFRONT_TEXT_MAX_VALUE_LENGTH) {
			return {
				ok: false,
				error: `storefrontText.${key} is too long (max ${STOREFRONT_TEXT_MAX_VALUE_LENGTH} characters)`,
			};
		}
		out[key] = raw;
	}
	return { ok: true, value: out };
}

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

export async function loadStorefrontTextOverridesFromKv(kv: {
	get(key: string): Promise<unknown>;
}): Promise<StorefrontTextMap> {
	return parseStorefrontText(await kv.get("settings:storefrontText"));
}

export async function storefrontTFromKv(kv: {
	get(key: string): Promise<unknown>;
}): Promise<(key: string, vars?: StorefrontTextVars) => string> {
	return createT(await loadStorefrontTextOverridesFromKv(kv));
}
