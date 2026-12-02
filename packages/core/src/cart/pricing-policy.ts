import type { PluginContext } from "emdash";
import { loadTableTaxResolver } from "../tax/rates";
import type { PricingPolicy } from "./calculate";

const precalculatedTax = Symbol("precalculatedCheckoutTax");
type TaxContext = PluginContext & { [precalculatedTax]?: true };

/**
 * Use a server-priced amount that already accounts for tax. Call this only
 * after a trusted integration has verified the cart belongs to its workflow.
 * Pass the returned context to each cart mutation and the checkout handler.
 */
export function withPrecalculatedTax<T extends PluginContext>(ctx: T): T {
	return { ...ctx, [precalculatedTax]: true };
}

export async function readPricingPolicy(ctx: TaxContext): Promise<PricingPolicy> {
	if (ctx[precalculatedTax]) return { taxMode: "flat", flatTaxPercent: 0 };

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
