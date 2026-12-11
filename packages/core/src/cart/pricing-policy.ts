import type { PluginContext } from "emdash";
import { loadTableTaxResolver } from "../tax/rates";
import type { InclusiveTaxDetails, Money } from "../types";
import type { PricingPolicy } from "./calculate";

const precalculatedTax = Symbol("precalculatedCheckoutTax");

/** Tax already included in the integration's server-priced cart total. */
export interface PrecalculatedTax extends InclusiveTaxDetails {
	amount: Money;
}

type TaxContext = PluginContext & { [precalculatedTax]?: true | PrecalculatedTax };

/**
 * Use a server-priced amount that already accounts for tax. Pass the
 * integration's tax amount and rate to record that tax on the cart and order
 * without adding it to the already-inclusive total. Call this only after a
 * trusted integration has verified the cart belongs to its workflow. The
 * cart stores the inclusive-tax mode for subsequent storefront requests; pass
 * a new breakdown when the trusted integration recalculates the quote.
 *
 * Omitting `tax` preserves the earlier behavior of suppressing store tax
 * without recording a tax breakdown.
 */
export function withPrecalculatedTax<T extends PluginContext>(ctx: T, tax?: PrecalculatedTax): T {
	if (
		tax &&
		(!Number.isInteger(tax.amount.amount) ||
			tax.amount.amount < 0 ||
			!Number.isFinite(tax.rate) ||
			tax.rate < 0 ||
			(tax.amount.amount > 0 && tax.rate === 0))
	) {
		throw new Error("Precalculated tax must have a non-negative amount and a positive rate.");
	}
	return { ...ctx, [precalculatedTax]: tax ?? true };
}

export async function readPricingPolicy(ctx: TaxContext): Promise<PricingPolicy> {
	const suppliedTax = ctx[precalculatedTax];
	if (suppliedTax) {
		return {
			taxMode: "flat",
			flatTaxPercent: 0,
			...(suppliedTax === true ? {} : { inclusiveTax: suppliedTax }),
		};
	}

	const mode = (await ctx.kv.get<string>("settings:taxMode")) ?? "flat";
	const taxMode = mode === "table" || mode === "stripe_tax" ? mode : "flat";
	const taxAppliesToShipping =
		(await ctx.kv.get<boolean>("settings:taxAppliesToShipping")) ?? false;
	const policy: PricingPolicy = { taxMode, taxAppliesToShipping };
	if (taxMode === "flat") {
		policy.flatTaxPercent = (await ctx.kv.get<number>("settings:flatTaxRatePercent")) ?? 0;
	}
	if (taxMode === "table") policy.taxResolver = await loadTableTaxResolver(ctx);
	return policy;
}
