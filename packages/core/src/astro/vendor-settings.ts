/**
 * The logic behind the vendor settings page (`VendorSettingsIsland`) and the
 * admin's shipping rule editor: what can be decided without a browser.
 *
 * Lives in `src/astro` because the island ships as source; its relative
 * imports must stay inside this folder. The types are the shapes the routes
 * in `src/routes/vendor-settings.ts` answer with.
 */

import { COUNTRY_TABLE, type CountryInfo, getCountryName } from "./countries";
import { minorUnitsFactor } from "./minor-units";

// ── Types ───────────────────────────────────────────────────────────────────

export interface ShippingRule {
	countries: string[];
	/** One fee per order, per currency, in minor units. */
	fee: Record<string, number>;
}

export interface VendorCoupon {
	id: string;
	code: string;
	discountType: string;
	discountValue: number;
	currency?: string;
	status: "active" | "inactive";
	startsAt?: string;
	endsAt?: string;
	usageLimit?: number;
	usageCount: number;
}

/** What `GET vendor/settings` answers. */
export interface VendorSettings {
	name: string;
	payoutCountry: string | null;
	hasPayoutAccount: boolean;
	sellBlock: string | null;
	shippingRules: ShippingRule[];
	coupons: VendorCoupon[];
	currencies: string[];
	/** Null: the provider cannot say. Empty: it could not be asked. */
	payoutCountries: string[] | null;
}

// ── The token ───────────────────────────────────────────────────────────────

/** The one `sessionStorage` key the token is kept under. */
export const VENDOR_TOKEN_KEY = "dashcommerce:vendorSettingsToken";

/**
 * The token to use when the page loads: the one in the URL fragment
 * (`#token=…`), else the one kept from an earlier load. `fromHash` tells the
 * page to store it and take the fragment out of the address bar.
 */
export function pickToken(
	hash: string,
	stored: string | null,
): { token: string | null; fromHash: boolean } {
	const fromLink = hash.startsWith("#") ? new URLSearchParams(hash.slice(1)).get("token") : null;
	if (fromLink) return { token: fromLink, fromHash: true };
	return { token: stored || null, fromHash: false };
}

// ── Money ───────────────────────────────────────────────────────────────────

function decimalsOf(currency: string): number {
	return String(minorUnitsFactor(currency)).length - 1;
}

/** An example amount in `currency`, for messages: "5.00", or "500" where there are no decimals. */
function exampleAmount(currency: string): string {
	return decimalsOf(currency) === 0
		? "500"
		: minorToInput(5 * minorUnitsFactor(currency), currency);
}

/** Minor units as the text of a fee input: 500 USD is "5.00", 500 JPY is "500". */
export function minorToInput(minor: number, currency: string): string {
	return (minor / minorUnitsFactor(currency)).toFixed(decimalsOf(currency));
}

/**
 * The text of a fee input as minor units, or null when it is not a plain
 * amount of 0 or more with no more decimals than the currency has. Read
 * digit by digit, so no amount is rounded.
 */
export function inputToMinor(input: string, currency: string): number | null {
	const match = /^(\d+)(?:\.(\d*))?$/.exec(input.trim());
	if (!match) return null;
	const decimals = decimalsOf(currency);
	const fraction = match[2] ?? "";
	if (fraction.length > decimals) return null;
	const minor = Number(`${match[1]}${fraction.padEnd(decimals, "0")}`);
	return Number.isSafeInteger(minor) ? minor : null;
}

// ── Shipping rules ──────────────────────────────────────────────────────────

/** A shipping rule as the form holds it: fees are the text of their inputs. */
export interface RuleDraft {
	countries: string[];
	/** One entry per store currency; "" means the vendor does not ship in it. */
	fees: Record<string, string>;
}

export function emptyRuleDraft(currencies: readonly string[]): RuleDraft {
	return { countries: [], fees: Object.fromEntries(currencies.map((c) => [c, ""])) };
}

/**
 * Stored rules as form rows. A fee in a currency the store no longer has is
 * left out: the server refuses a rule that carries one.
 */
export function rulesToDrafts(
	rules: readonly ShippingRule[],
	currencies: readonly string[],
): RuleDraft[] {
	return rules.map((rule) => ({
		countries: [...rule.countries],
		fees: Object.fromEntries(
			currencies.map((currency) => {
				const fee = rule.fee?.[currency];
				return [currency, typeof fee === "number" ? minorToInput(fee, currency) : ""];
			}),
		),
	}));
}

/**
 * Form rows as the rules to send, or a message naming the row that is wrong.
 * The same checks as the server's `parseShippingRules`, which still decides.
 */
export function draftsToRules(
	drafts: readonly RuleDraft[],
	currencies: readonly string[],
): { rules: ShippingRule[] } | { error: string } {
	const seen = new Set<string>();
	const rules: ShippingRule[] = [];
	for (const [index, draft] of drafts.entries()) {
		const at = `Rule ${index + 1}`;
		if (draft.countries.length === 0) return { error: `${at}: choose at least one country.` };
		for (const country of draft.countries) {
			if (seen.has(country)) return { error: `${at}: ${country} is already in another rule.` };
			seen.add(country);
		}
		const fee: Record<string, number> = {};
		for (const currency of currencies) {
			const text = (draft.fees[currency] ?? "").trim();
			if (!text) continue;
			const minor = inputToMinor(text, currency);
			if (minor === null) {
				return {
					error: `${at}: the ${currency} fee must be an amount like ${exampleAmount(currency)}, 0 or more.`,
				};
			}
			fee[currency] = minor;
		}
		if (Object.keys(fee).length === 0) {
			return { error: `${at}: enter a fee in at least one currency.` };
		}
		rules.push({ countries: [...draft.countries], fee });
	}
	return { rules };
}

/** The countries the rules other than `index` cover: a country may be in one rule only. */
export function countriesInOtherRules(drafts: readonly RuleDraft[], index: number): Set<string> {
	return new Set(drafts.flatMap((draft, i) => (i === index ? [] : draft.countries)));
}

// ── Selling ─────────────────────────────────────────────────────────────────

/**
 * What the vendor is told about selling, first line first. `sellBlock` from
 * `GET vendor/settings` is asked without a product, so it never knows about
 * shipping: `hasShippingRules` adds that.
 */
export function sellStatusLines(sellBlock: string | null, hasShippingRules: boolean): string[] {
	const first =
		sellBlock === null || sellBlock === "no_shipping_rules"
			? "You are ready to sell."
			: sellBlock === "no_payout_account"
				? "You cannot sell yet. Set up your payouts below."
				: sellBlock === "suspended"
					? "The store has paused your selling. Contact the store."
					: "You cannot sell yet. Ask the store to check your vendor account.";
	return hasShippingRules
		? [first]
		: [
				first,
				"Physical products cannot be bought until you add where you ship, under Shipping below.",
			];
}

/** The vendor list's one-line status, from `sellBlock` and `shipsPhysical` on `GET admin/vendors`. */
export function adminSellStatus(
	sellBlock: string | null | undefined,
	shipsPhysical: boolean | undefined,
): string {
	const status =
		sellBlock === "suspended"
			? "Suspended"
			: sellBlock === "no_payout_account"
				? "No payout account"
				: sellBlock === "missing"
					? "Not found"
					: "Selling";
	return shipsPhysical === false
		? `${status}, no shipping rules (physical products cannot be bought)`
		: status;
}

// ── Payouts ─────────────────────────────────────────────────────────────────

/**
 * The countries the payout select offers, or null when the provider could
 * not be reached (an empty list) and the vendor should try again.
 */
export function payoutCountryOptions(
	payoutCountries: readonly string[] | null,
): CountryInfo[] | null {
	if (payoutCountries === null) return [...COUNTRY_TABLE];
	if (payoutCountries.length === 0) return null;
	return payoutCountries
		.map((code) => ({ code, name: getCountryName(code) }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What the payouts section shows. An account that exists but cannot be paid
 * yet (Stripe's onboarding left half way) still offers the way back in.
 */
export function payoutView(
	settings: Pick<VendorSettings, "hasPayoutAccount" | "payoutCountry" | "sellBlock">,
): {
	chooseCountry: boolean;
	onboarding: "Set up payouts" | "Continue payout setup" | null;
	done: boolean;
} {
	const unfinished = settings.hasPayoutAccount && settings.sellBlock === "no_payout_account";
	return {
		chooseCountry: !settings.hasPayoutAccount,
		onboarding: !settings.payoutCountry
			? null
			: unfinished
				? "Continue payout setup"
				: settings.hasPayoutAccount
					? null
					: "Set up payouts",
		done: settings.hasPayoutAccount && !unfinished,
	};
}

// ── Coupons ─────────────────────────────────────────────────────────────────

/**
 * The coupon kinds a vendor can create, and the server `discountType` each
 * one is. A vendor's coupon is measured on that vendor's lines only, so the
 * `_cart` types mean "their items"; the `_product` types differ only with a
 * product list, which this form does not have.
 */
export const COUPON_KINDS = [
	{ kind: "percent", label: "Percentage off your items", discountType: "percent_cart" },
	{ kind: "fixed", label: "Fixed amount off your items", discountType: "fixed_cart" },
	{ kind: "free_shipping", label: "Free shipping on your items", discountType: "free_shipping" },
] as const;

export type CouponKind = (typeof COUPON_KINDS)[number]["kind"];

/** The new-coupon form: every field is the text of its input. */
export interface CouponDraft {
	code: string;
	kind: CouponKind;
	value: string;
	currency: string;
	/** `YYYY-MM-DD` from a date input, or "". */
	startsAt: string;
	endsAt: string;
	usageLimit: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The body for `POST vendor/settings/coupons`, or what is wrong with the form. */
export function couponPayload(
	draft: CouponDraft,
	currencies: readonly string[],
): { payload: Record<string, unknown> } | { error: string } {
	const code = draft.code.trim();
	if (!code) return { error: "Enter a coupon code." };
	const payload: Record<string, unknown> = { code };

	if (draft.kind === "percent") {
		const percent = Number(draft.value.trim());
		if (!draft.value.trim() || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
			return { error: "Enter a percentage above 0, up to 100." };
		}
		payload.discountType = "percent_cart";
		payload.discountValue = percent;
	} else if (draft.kind === "fixed") {
		if (!currencies.includes(draft.currency)) return { error: "Choose the coupon's currency." };
		const minor = inputToMinor(draft.value, draft.currency);
		if (minor === null || minor === 0) {
			return {
				error: `Enter the amount off, like ${exampleAmount(draft.currency)}, above 0.`,
			};
		}
		payload.discountType = "fixed_cart";
		payload.discountValue = minor;
		payload.currency = draft.currency;
	} else {
		payload.discountType = "free_shipping";
		payload.discountValue = 0;
	}

	for (const key of ["startsAt", "endsAt"] as const) {
		const day = draft[key];
		if (!day) continue;
		// The whole first day and the whole last day, in UTC, as the admin's coupon form sends them.
		const iso = `${day}T${key === "startsAt" ? "00:00:00.000" : "23:59:59.999"}Z`;
		if (!DATE.test(day) || Number.isNaN(Date.parse(iso))) {
			return { error: "Enter each date as a day, like 2026-12-31." };
		}
		payload[key] = iso;
	}
	if (draft.startsAt && draft.endsAt && draft.startsAt > draft.endsAt) {
		return { error: "The end date is before the start date." };
	}

	const limit = draft.usageLimit.trim();
	if (limit) {
		if (!/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit)) || Number(limit) < 1) {
			return { error: "The usage limit must be a whole number, 1 or more." };
		}
		payload.usageLimit = Number(limit);
	}
	return { payload };
}

/** What a coupon does, in the vendor's words. */
export function describeCoupon(coupon: VendorCoupon): string {
	if (coupon.discountType === "free_shipping") return "Free shipping on your items";
	if (coupon.discountType.startsWith("percent_")) return `${coupon.discountValue}% off your items`;
	const amount = minorToInput(coupon.discountValue, coupon.currency ?? "");
	return [amount, coupon.currency, "off your items"].filter(Boolean).join(" ");
}

/** Whether a shopper could use the coupon now, as one word or two. */
export function couponState(coupon: VendorCoupon, now = Date.now()): string {
	if (coupon.status !== "active") return "Inactive";
	if (coupon.endsAt && Date.parse(coupon.endsAt) < now) return "Ended";
	if (coupon.startsAt && Date.parse(coupon.startsAt) > now) return "Not started";
	if (coupon.usageLimit !== undefined && coupon.usageCount >= coupon.usageLimit) return "Used up";
	return "Active";
}
