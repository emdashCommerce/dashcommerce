/**
 * What a provider that declares `capabilities.splits` is sent: an exact
 * minor-unit amount per vendor account, plus the platform remainder. The
 * amounts come from `computeSellerSplits`; a provider must not reprice or
 * invent shares.
 */

import type { PluginContext } from "emdash";
import type { PaymentProviderSplitAllocation } from "../payment-provider";
import type { CartState, SellerSplit } from "../types";
import { computeSellerSplits } from "./seller-splits";

export interface ProviderSplitPlan {
	currency: string;
	/** One row per seller, the platform included when it has lines of its own. */
	sellers: SellerSplit[];
	allocations: PaymentProviderSplitAllocation[];
	/** Total minus every allocation: the platform's own lines and its fees. */
	platformRemainderMinor: number;
}

/**
 * Build the allocations for a cart. Each vendor is allocated what they are
 * paid: their items less their part of the discounts, plus their shipping
 * and tax, less the platform fee.
 *
 * Throws with a merchant-readable message when the split cannot be worked
 * out exactly (see `computeSellerSplits`). The caller turns that into a 409
 * rather than silently charging the platform account.
 */
export async function computeProviderSplit(
	ctx: PluginContext,
	cart: CartState,
	providerId: string,
): Promise<ProviderSplitPlan> {
	const sellers = await computeSellerSplits(ctx, cart, providerId);
	const allocations = sellers.flatMap((seller): PaymentProviderSplitAllocation[] =>
		seller.vendorId && seller.accountReference
			? [
					{
						vendorId: seller.vendorId,
						accountReference: seller.accountReference,
						amountMinor: seller.vendorAmount.amount,
					},
				]
			: [],
	);
	const allocated = allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
	return {
		currency: cart.currency.trim().toUpperCase(),
		sellers,
		allocations,
		platformRemainderMinor: cart.total.amount - allocated,
	};
}
