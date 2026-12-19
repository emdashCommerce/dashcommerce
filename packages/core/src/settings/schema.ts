/**
 * Settings schema — the authoritative value-shape contract for every key in
 * `settings:*` KV. Used by the admin settings POST route to reject bad
 * writes, and indirectly by the admin form to mirror validation inline.
 *
 * Each validator returns either `{ ok: true, value }` with a coerced value,
 * or `{ ok: false, error }` with a human-readable message. Callers do not
 * need to understand the internal coercion rules — they only check `ok`.
 */

import { DEFAULT_SKIN_VALUE, SKIN_ID_PATTERN } from "../astro/skin-contract";
import { isValidCountryCode } from "../data/countries";
import { isValidCurrencyCode, normalizeCurrencyList } from "../data/currencies";
import { validateStorefrontText } from "../astro/storefront-text";

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

function ok<T>(value: T): Result<T> {
	return { ok: true, value };
}
function bad(error: string): Result<never> {
	return { ok: false, error };
}

function asBool(v: unknown, key: string): Result<boolean> {
	if (typeof v === "boolean") return ok(v);
	return bad(`${key} must be a boolean`);
}

function asInt(v: unknown, key: string, min?: number, max?: number): Result<number> {
	if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)) {
		return bad(`${key} must be an integer`);
	}
	if (min !== undefined && v < min) return bad(`${key} must be ≥ ${min}`);
	if (max !== undefined && v > max) return bad(`${key} must be ≤ ${max}`);
	return ok(v);
}

function asNumber(v: unknown, key: string, min?: number, max?: number): Result<number> {
	if (typeof v !== "number" || !Number.isFinite(v)) {
		return bad(`${key} must be a number`);
	}
	if (min !== undefined && v < min) return bad(`${key} must be ≥ ${min}`);
	if (max !== undefined && v > max) return bad(`${key} must be ≤ ${max}`);
	return ok(v);
}

function asPercent(v: unknown, key: string): Result<number> {
	return asNumber(v, key, 0, 100);
}

function asStringWithPrefix(v: unknown, key: string, prefixes: string[]): Result<string> {
	if (typeof v !== "string" || v.trim() === "") {
		return bad(`${key} must be a non-empty string`);
	}
	const s = v.trim();
	if (!prefixes.some((p) => s.startsWith(p))) {
		return bad(`${key} must start with one of: ${prefixes.join(", ")}`);
	}
	return ok(s);
}

export const SETTINGS_KEYS = [
	"defaultCurrency",
	"storeCountry",
	"enabledCurrencies",
	"currencyByCountry",
	"taxMode",
	"flatTaxRatePercent",
	"taxAppliesToShipping",
	"pricesIncludeTax",
	"reviewsRequireApproval",
	"reviewsRequirePurchase",
	"downloadTokenTtlHours",
	"downloadMaxUses",
	"downloadGrantExpiryDays",
	"abandonedCartDelayHours",
	"abandonedCartTokenTtlDays",
	"connectEnabled",
	"connectPlatformFeePercent",
	"stripeSecretKey",
	"stripePublishableKey",
	"stripeWebhookSecret",
	"stripeConnectWebhookSecret",
	"vendorApplications",
	"checkoutMode",
	"paymentProvider",
	"storefrontSkin",
	"allowSkinPreview",
	"storefrontText",
	"customerAccountsEnabled",
	"extensionSecret",
	"counterSalesEnabled",
	"counterIdleMinutes",
	"storeEmail",
] as const;

/** Minutes without use before the Counter sale page closes the counter. */
export const DEFAULT_COUNTER_IDLE_MINUTES = 15;

export type SettingsKey = (typeof SETTINGS_KEYS)[number];

export const SECRET_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>([
	"stripeSecretKey",
	"stripeWebhookSecret",
	"stripeConnectWebhookSecret",
	"extensionSecret",
]);

/** Sentinel the admin form writes when a secret is left untouched. */
export const MASKED_SECRET_PREFIX = "••••";

export const TAX_MODES = ["flat", "table", "stripe_tax"] as const;
export type TaxMode = (typeof TAX_MODES)[number];

/**
 * `hosted`   — redirect to Stripe's hosted Checkout page (SAQ-A, default).
 * `embedded` — use Stripe Elements in the storefront (SAQ-A EP). Legacy.
 *
 * Default is `hosted` for any site that doesn't explicitly set this, which
 * means upgrading DashCommerce *will* flip the checkout flow on existing
 * sites. The trade-off is worth it: lower PCI scope, less UI to maintain,
 * better mobile UX. Merchants who need the embedded flow for custom
 * branding reasons can opt in.
 */
/**
 * How sellers join a marketplace: `approve` (the operator approves each
 * application), `open` (anyone who applies is sent their settings link) or
 * `closed` (no applications).
 */
export const VENDOR_APPLICATION_MODES = ["approve", "open", "closed"] as const;
export type VendorApplicationMode = (typeof VENDOR_APPLICATION_MODES)[number];

export const CHECKOUT_MODES = ["hosted", "embedded"] as const;
export type CheckoutMode = (typeof CHECKOUT_MODES)[number];
export const DEFAULT_CHECKOUT_MODE: CheckoutMode = "hosted";

/**
 * Validate a single settings key/value pair. Callers that need cross-key
 * checks (e.g. defaultCurrency ∈ enabledCurrencies) use `validateSettings`
 * below.
 */
export function validateSettingsKey(
	key: string,
	value: unknown,
	extraSecret?: ExtraSecretSetting,
): Result<unknown> {
	const extra = SETTINGS_KEYS.includes(key as SettingsKey) ? undefined : extraSecret?.(key);
	if (extra) return validateExtraSecret(key, value, extra);
	switch (key as SettingsKey) {
		case "defaultCurrency": {
			if (typeof value !== "string") return bad("defaultCurrency must be a string");
			const code = value.toUpperCase();
			if (!isValidCurrencyCode(code)) {
				return bad(`defaultCurrency ${value} is not a valid ISO-4217 code`);
			}
			return ok(code);
		}
		case "storeCountry": {
			// Where the shop is based: checkout starts on this country.
			// Optional; null clears it.
			if (value === null) return ok(null);
			if (typeof value !== "string") return bad("storeCountry must be a string");
			const code = value.trim().toUpperCase();
			if (!isValidCountryCode(code)) {
				return bad(`storeCountry ${value} is not a valid ISO 3166-1 alpha-2 code`);
			}
			return ok(code);
		}
		case "enabledCurrencies": {
			if (!Array.isArray(value)) return bad("enabledCurrencies must be an array");
			const codes = normalizeCurrencyList(value);
			if (codes.length !== value.length) {
				return bad("enabledCurrencies contains duplicates or invalid ISO-4217 codes");
			}
			if (codes.length === 0) return bad("enabledCurrencies cannot be empty");
			return ok(codes);
		}
		case "currencyByCountry": {
			// Starting currency for visitors from each country: { KE: "KES" }.
			// Null clears it. Currencies are checked against the enabled ones
			// in validateSettings.
			if (value === null) return ok({});
			if (typeof value !== "object" || Array.isArray(value)) {
				return bad("currencyByCountry must be an object of country → currency");
			}
			const map: Record<string, string> = {};
			for (const [rawCountry, rawCurrency] of Object.entries(value as Record<string, unknown>)) {
				const country = rawCountry.trim().toUpperCase();
				if (!isValidCountryCode(country)) {
					return bad("Use a two-letter country code, such as KE.");
				}
				const currency = typeof rawCurrency === "string" ? rawCurrency.trim().toUpperCase() : "";
				if (!isValidCurrencyCode(currency)) {
					return bad(`${country}: choose one of the shop's enabled currencies.`);
				}
				map[country] = currency;
			}
			return ok(map);
		}
		case "taxMode": {
			if (typeof value !== "string" || !TAX_MODES.includes(value as TaxMode)) {
				return bad(`taxMode must be one of: ${TAX_MODES.join(", ")}`);
			}
			return ok(value);
		}
		case "flatTaxRatePercent":
		case "connectPlatformFeePercent":
			return asPercent(value, key);
		case "taxAppliesToShipping":
		case "pricesIncludeTax":
		case "allowSkinPreview":
		case "reviewsRequireApproval":
		case "reviewsRequirePurchase":
		case "connectEnabled":
		case "customerAccountsEnabled":
		case "counterSalesEnabled":
			return asBool(value, key);
		case "counterIdleMinutes":
			return asInt(value, key, 1, 240);
		case "storeEmail": {
			// The shop's own address. A counter sale with no customer email
			// gives it to the provider. Optional; null or "" clears it.
			if (value === null || value === "") return ok(null);
			if (typeof value !== "string") return bad("storeEmail must be a string");
			const email = value.trim().toLowerCase();
			if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
				return bad("Enter a valid email address, for example shop@example.com");
			}
			return ok(email);
		}
		case "downloadTokenTtlHours":
			return asInt(value, key, 1, 24 * 365);
		case "downloadMaxUses":
			return asInt(value, key, 1, 10_000);
		case "downloadGrantExpiryDays":
			return asInt(value, key, 1, 10 * 365);
		case "abandonedCartDelayHours":
			return asInt(value, key, 1, 24 * 30);
		case "abandonedCartTokenTtlDays":
			return asInt(value, key, 1, 365);
		case "stripeSecretKey":
			return asStringWithPrefix(value, key, ["sk_test_", "sk_live_", "rk_test_", "rk_live_"]);
		case "stripePublishableKey":
			return asStringWithPrefix(value, key, ["pk_test_", "pk_live_"]);
		case "stripeWebhookSecret":
		case "stripeConnectWebhookSecret":
			return asStringWithPrefix(value, key, ["whsec_"]);
		case "vendorApplications": {
			if (
				typeof value !== "string" ||
				!VENDOR_APPLICATION_MODES.includes(value as VendorApplicationMode)
			) {
				return bad(`vendorApplications must be one of: ${VENDOR_APPLICATION_MODES.join(", ")}`);
			}
			return ok(value);
		}
		case "checkoutMode": {
			if (typeof value !== "string" || !CHECKOUT_MODES.includes(value as CheckoutMode)) {
				return bad(`checkoutMode must be one of: ${CHECKOUT_MODES.join(", ")}`);
			}
			return ok(value);
		}
		case "paymentProvider": {
			if (typeof value !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(value)) {
				return bad("paymentProvider must be a lowercase id (e.g. stripe, paystack, mock)");
			}
			return ok(value);
		}
		case "extensionSecret": {
			if (typeof value !== "string" || value.trim().length < 16) {
				return bad("extensionSecret must be at least 16 characters");
			}
			return ok(value.trim());
		}
		case "storefrontSkin": {
			// The active skin's id; "" (or "default") is the template's own look.
			// Whether the skin exists is checked by the caller (it needs storage).
			if (value === null) return ok("");
			if (typeof value !== "string") return bad("storefrontSkin must be a string");
			const id = value.trim();
			if (id === "" || id === DEFAULT_SKIN_VALUE) return ok("");
			if (!SKIN_ID_PATTERN.test(id)) return bad(`storefrontSkin "${value}" is not a skin id`);
			return ok(id);
		}
		case "storefrontText": {
			const parsed = validateStorefrontText(value);
			return parsed.ok ? ok(parsed.value) : bad(parsed.error);
		}
		default:
			return bad(`Unknown settings key: ${key}`);
	}
}

/**
 * Describes a setting outside the fixed schema that the caller recognises,
 * e.g. a registered payment provider's credential. Kept as a callback so
 * this module stays free of runtime registries (the admin bundle imports it).
 */
export type ExtraSecretSetting = (key: string) => { prefixes?: readonly string[] } | undefined;

function validateExtraSecret(
	key: string,
	value: unknown,
	spec: { prefixes?: readonly string[] },
): Result<unknown> {
	if (typeof value !== "string" || value.trim() === "") {
		return bad(`${key} must be a non-empty string`);
	}
	const prefixes = spec.prefixes ?? [];
	return prefixes.length > 0 ? asStringWithPrefix(value, key, [...prefixes]) : ok(value.trim());
}

export interface SettingsValidationReport {
	ok: boolean;
	values: Record<string, unknown>;
	errors: Record<string, string>;
}

/**
 * Validate and coerce a partial settings payload. Cross-field checks are
 * applied after per-key validation so that consumers see precise messages.
 * Pass `context.currentEnabledCurrencies` to enforce `defaultCurrency ∈
 * enabledCurrencies` when enabledCurrencies is not being changed in the
 * same patch.
 */
export function validateSettings(
	patch: Record<string, unknown>,
	context: {
		currentEnabledCurrencies?: unknown;
		extraSecret?: ExtraSecretSetting;
		/** True when a skin with this id exists (built-in or uploaded). */
		skinExists?: (id: string) => boolean;
	} = {},
): SettingsValidationReport {
	const values: Record<string, unknown> = {};
	const errors: Record<string, string> = {};

	for (const [k, v] of Object.entries(patch)) {
		if (!SETTINGS_KEYS.includes(k as SettingsKey)) {
			const extra = context.extraSecret?.(k);
			if (!extra) {
				errors[k] = `Unknown settings key: ${k}`;
				continue;
			}
			if (typeof v === "string" && v.startsWith(MASKED_SECRET_PREFIX)) continue;
			const res = validateExtraSecret(k, v, extra);
			if (res.ok) values[k] = res.value;
			else errors[k] = res.error;
			continue;
		}
		if (
			SECRET_SETTINGS_KEYS.has(k) &&
			typeof v === "string" &&
			v.startsWith(MASKED_SECRET_PREFIX)
		) {
			// Untouched mask: silently drop from payload so the secret is preserved.
			continue;
		}
		const res = validateSettingsKey(k, v);
		if (res.ok) values[k] = res.value;
		else errors[k] = res.error;
	}

	const nextCurrencies =
		"enabledCurrencies" in values
			? (values.enabledCurrencies as string[])
			: Array.isArray(context.currentEnabledCurrencies)
				? normalizeCurrencyList(context.currentEnabledCurrencies)
				: undefined;

	if ("defaultCurrency" in values && nextCurrencies) {
		const def = values.defaultCurrency as string;
		if (nextCurrencies.length > 0 && !nextCurrencies.includes(def)) {
			errors.defaultCurrency = `defaultCurrency ${def} must be one of enabledCurrencies: ${nextCurrencies.join(", ")}`;
		}
	}

	if (typeof values.storefrontSkin === "string" && values.storefrontSkin !== "") {
		const id = values.storefrontSkin;
		if (context.skinExists && !context.skinExists(id)) {
			errors.storefrontSkin = `storefrontSkin "${id}" is not a built-in or uploaded skin`;
		}
	}

	if ("currencyByCountry" in values && nextCurrencies) {
		const map = values.currencyByCountry as Record<string, string>;
		const notEnabled = Object.values(map).find((c) => !nextCurrencies.includes(c));
		if (notEnabled) {
			errors.currencyByCountry = `Enable ${notEnabled} under Enabled currencies before using it for a country.`;
		}
	}

	return { ok: Object.keys(errors).length === 0, values, errors };
}
