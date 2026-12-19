import type { PluginContext } from "emdash";
import { loadTaxRates } from "../tax/rates";
import { tableTaxResolver } from "../tax/calculate";
import type { CartState, FrozenTaxPolicy, InclusiveTaxDetails, Money } from "../types";
import type { PricingPolicy } from "./calculate";

const precalculatedTax = Symbol("precalculatedCheckoutTax");

/** Tax already included in the integration's server-priced cart total. */
export interface PrecalculatedTax extends InclusiveTaxDetails {
	amount: Money;
}

type TaxContext = PluginContext & { [precalculatedTax]?: PrecalculatedTax };

/**
 * Use a server-priced amount that already accounts for tax. Pass the
 * integration's tax amount and rate to record that tax on the cart and order
 * without adding it to the already-inclusive total. Call this only after a
 * trusted integration has verified the cart belongs to its workflow. The
 * cart stores the inclusive-tax mode for subsequent storefront requests; pass
 * a new breakdown when the trusted integration recalculates the quote. The
 * breakdown is required so a trusted integration cannot silently suppress
 * store tax without recording what was included.
 */
export function withPrecalculatedTax<T extends PluginContext>(ctx: T, tax: PrecalculatedTax): T {
	if (
		!tax ||
		!Number.isInteger(tax.amount.amount) ||
		tax.amount.amount < 0 ||
		!Number.isFinite(tax.rate) ||
		tax.rate < 0 ||
		(tax.amount.amount > 0 && tax.rate === 0)
	) {
		throw new Error(
			"Precalculated tax must include an integer non-negative amount and a non-negative rate.",
		);
	}
	return { ...ctx, [precalculatedTax]: tax };
}

export async function readPricingPolicy(ctx: TaxContext): Promise<PricingPolicy> {
	const suppliedTax = ctx[precalculatedTax];
	if (suppliedTax) {
		return {
			taxMode: "flat",
			flatTaxPercent: 0,
			inclusiveTax: suppliedTax,
		};
	}

	const mode = (await ctx.kv.get<string>("settings:taxMode")) ?? "flat";
	const taxMode = mode === "table" || mode === "stripe_tax" ? mode : "flat";
	const taxAppliesToShipping =
		(await ctx.kv.get<boolean>("settings:taxAppliesToShipping")) ?? false;
	const policy: PricingPolicy = { taxMode, taxAppliesToShipping };
	// Stripe Tax adds tax at Stripe, which cannot honour listed prices that
	// already include it. `recalculate` ignores the setting in that mode and
	// checkout refuses it (see `includedWithStripeTax`) instead of overcharging.
	if ((await ctx.kv.get<boolean>("settings:pricesIncludeTax")) === true) {
		policy.pricesIncludeTax = true;
	}
	if (taxMode === "flat") {
		policy.flatTaxPercent = (await ctx.kv.get<number>("settings:flatTaxRatePercent")) ?? 0;
	}
	if (taxMode === "table") {
		const rates = await loadTaxRates(ctx);
		policy.taxRates = rates;
		policy.taxResolver = tableTaxResolver(rates);
	}
	return policy;
}

/**
 * Stripe Tax together with prices that include tax cannot be priced safely:
 * Stripe would add tax on top of the listed price. A trusted quote is exempt.
 */
export function includedWithStripeTax(policy: PricingPolicy, trustedQuote: boolean): boolean {
	return policy.taxMode === "stripe_tax" && policy.pricesIncludeTax === true && !trustedQuote;
}

export const PRICES_INCLUDE_TAX_UNSUPPORTED = {
	error:
		"Prices include tax cannot be combined with Stripe Tax. Turn off Prices include tax in Settings → Tax, or use the flat or table tax mode.",
	code: "prices_include_tax_unsupported",
} as const;

/** A trusted integration's quote: supplied now, or already saved on the cart. */
export function hasTrustedQuote(policy: PricingPolicy, cart: Pick<CartState, "inclusiveTax">): boolean {
	return Boolean(policy.inclusiveTax || (cart.inclusiveTax && cart.inclusiveTax.source !== "store"));
}

/**
 * The cart for a checkout draft. A cart priced under the shop's inclusive
 * setting carries the policy it was priced under; this is kept in the draft
 * only (server side), so settlement cannot drift with later settings changes.
 */
export function freezeIncludedTax(cart: CartState, policy: PricingPolicy): CartState {
	if (cart.inclusiveTax?.source !== "store") return cart;
	const frozen: FrozenTaxPolicy = {
		mode: policy.taxMode === "table" ? "table" : "flat",
		flatPercent: policy.flatTaxPercent ?? 0,
		freightAll: policy.taxAppliesToShipping === true,
		rates: policy.taxRates ?? [],
	};
	return { ...cart, inclusiveTax: { ...cart.inclusiveTax, frozen } };
}
