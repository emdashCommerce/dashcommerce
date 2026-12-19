/**
 * Tax — flat & table implementations.
 *
 * `flat` is a single percentage read from plugin settings.
 * `table` looks up rates by country/region/postal code match, descending
 * priority, respecting tax class. A rate limited to a region or postcode
 * only applies when the address has that region or postcode. At the same
 * priority only the most specific match applies (postcode, then region,
 * then country); different priorities stack.
 *
 * Stripe Tax path is invoked during Payment Intent creation in Phase 5 —
 * not here — because it consumes a PaymentIntent id.
 */

import type { PricingPolicy } from "../cart/calculate";
import { regionCode } from "../data/regions";
import { money, percent as pct, type Money } from "../money";
import type { CountryCode, TaxLine, TaxRate } from "../types";
import { includedTaxByRate } from "./included";

/** The tax class every cart line is taxed under until lines carry their own. */
export const STANDARD_TAX_CLASS = "standard";

export interface TableLookup {
	country: CountryCode;
	region?: string;
	postalCode?: string;
	taxClass: string;
}

export function selectApplicableRates(
	rates: TaxRate[],
	lookup: TableLookup,
): TaxRate[] {
	const matches = rates.filter((r) => {
		if (normaliseCode(r.country) !== normaliseCode(lookup.country)) return false;
		if (
			r.region &&
			normaliseRegion(lookup.country, r.region) !== normaliseRegion(lookup.country, lookup.region)
		) {
			return false;
		}
		// A rate limited to a postcode needs one: with none given, skip it
		// rather than apply every postcode's rate.
		if (r.postalCode) {
			const postalCode = normalisePostalCode(lookup.postalCode);
			if (!postalCode || !postalCode.startsWith(normalisePostalCode(r.postalCode))) return false;
		}
		if (r.taxClass !== lookup.taxClass) return false;
		return true;
	});
	return mostSpecificPerPriority(matches).sort((a, b) => a.priority - b.priority);
}

/**
 * How narrowly a rate is limited: a postcode is narrower than a region,
 * and a region narrower than the whole country.
 */
function specificity(rate: TaxRate): number {
	return (rate.postalCode ? 2 : 0) + (rate.region ? 1 : 0);
}

/**
 * At one priority only the most specific matching rates apply, so a
 * Nairobi rate replaces the Kenya-wide rate at the same priority instead
 * of adding to it. Rates at different priorities still stack (state plus
 * county, say, at priorities 1 and 2).
 */
function mostSpecificPerPriority(matches: TaxRate[]): TaxRate[] {
	const narrowest = new Map<number, number>();
	for (const r of matches) {
		narrowest.set(r.priority, Math.max(narrowest.get(r.priority) ?? 0, specificity(r)));
	}
	return matches.filter((r) => specificity(r) === narrowest.get(r.priority));
}

/** Country and region codes compare without case: "gb" matches a "GB" rate. */
function normaliseCode(value: string | undefined): string {
	return (value ?? "").trim().toUpperCase();
}

/**
 * Regions compare as the cart stores them (see `regionCode`): a rate saved
 * as "Nairobi", "KE-30" or "30" matches an address whose region is `30`,
 * without case or surrounding spaces.
 */
function normaliseRegion(country: string, value: string | undefined): string {
	return normaliseCode(regionCode(country, value ?? ""));
}

/**
 * Postcodes compare without case or spaces: "sw1a 1aa" matches a "SW1A" rate.
 * Shipping zones compare postcodes the same way (see `shipping/postcodes`).
 */
export function normalisePostalCode(value: string | undefined): string {
	return (typeof value === "string" ? value : "").replace(/\s+/g, "").toUpperCase();
}

/**
 * Table-mode resolver for `recalculate`: the shop's rates matched against
 * the cart's address. No address (or no country) yet means no tax lines;
 * they appear once the customer says where the order goes.
 */
export function tableTaxResolver(rates: TaxRate[]): NonNullable<PricingPolicy["taxResolver"]> {
	return ({ base, address, included, freight }) => {
		if (!address?.country) return [];
		const applicable = selectApplicableRates(rates, {
			country: address.country,
			region: address.region || undefined,
			postalCode: address.postalCode || undefined,
			taxClass: STANDARD_TAX_CLASS,
		});
		return included
			? tableTaxLinesIncluded(base, applicable, freight)
			: tableTaxLines(base, applicable);
	};
}

export function tableTaxLines(base: Money, rates: TaxRate[]): TaxLine[] {
	const lines: TaxLine[] = [];
	let runningBase = base;
	for (const r of rates) {
		const applicable = r.compound ? runningBase : base;
		const amount = pct(applicable, r.rate);
		lines.push({ label: r.name, amount, rate: r.rate });
		if (r.compound) {
			// accumulate into base for subsequent compounds
			runningBase = { ...runningBase, amount: runningBase.amount + amount.amount };
		}
	}
	return lines;
}

/**
 * The tax already inside a tax-inclusive price, one line per matched rate
 * (a rate whose share rounds to nothing still gets a zero line, as in
 * `tableTaxLines`). `goods` is what the shopper pays for the taxable goods.
 * `freight` is the shipping charge, which only rates that apply to freight
 * (their own flag, or `freightTaxedByAll` from the shop-wide setting) tax. The
 * arithmetic is exact; see `includedTaxByRate`.
 */
export function tableTaxLinesIncluded(
	goods: Money,
	rates: TaxRate[],
	freight?: { amount: Money; allRates: boolean },
): TaxLine[] {
	const freightGross = freight?.amount.amount ?? 0;
	if (rates.length === 0 || (goods.amount <= 0 && freightGross <= 0)) return [];
	const amounts = includedTaxByRate(
		Math.max(0, goods.amount),
		Math.max(0, freightGross),
		rates.map((r) => ({
			percent: r.rate,
			compound: r.compound,
			onFreight: freight?.allRates === true || r.appliesToShipping === true,
		})),
	);
	return rates.map((r, i) => ({
		label: r.name,
		amount: money(goods.currency, amounts[i] ?? 0),
		rate: r.rate,
	}));
}
