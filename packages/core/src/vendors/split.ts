/**
 * The Stripe Connect view of a cart's split: whether it is one vendor's cart,
 * which a destination charge can pay, and that vendor's account and fee.
 * The amounts come from `computeSellerSplits`.
 */

import type { PluginContext } from "emdash";
import type { Money } from "../money";
import type { CartState, SellerSplit } from "../types";
import { computeSellerSplits } from "./seller-splits";

export interface VendorGroup {
	vendorId: string;
	stripeAccountId: string;
	platformFeePercent: number;
	itemsSubtotal: Money;
	applicationFee: Money;
	vendorAmount: Money;
}

export interface SplitPlan {
	currency: string;
	/** When the cart has no vendor-owned items → classic single-PI flow. */
	mode: "platform" | "single-vendor" | "multi-vendor";
	/** One row per seller, the platform included when it has lines of its own. */
	sellers: SellerSplit[];
	vendorGroups: VendorGroup[];
}

/** Is Stripe Connect turned on at the store level? */
export async function connectEnabled(ctx: PluginContext): Promise<boolean> {
	return (await ctx.kv.get<boolean>("settings:connectEnabled")) ?? false;
}

export async function computeSplit(ctx: PluginContext, cart: CartState): Promise<SplitPlan> {
	const sellers = await computeSellerSplits(ctx, cart, "stripe");
	const vendorGroups = sellers.flatMap((seller): VendorGroup[] =>
		seller.vendorId && seller.accountReference
			? [
					{
						vendorId: seller.vendorId,
						stripeAccountId: seller.accountReference,
						platformFeePercent: seller.platformFeePercent,
						itemsSubtotal: seller.itemsSubtotal,
						applicationFee: seller.platformFee,
						vendorAmount: seller.vendorAmount,
					},
				]
			: [],
	);
	return {
		currency: cart.currency,
		mode:
			vendorGroups.length === 0
				? "platform"
				: sellers.length === 1
					? "single-vendor"
					: "multi-vendor",
		sellers,
		vendorGroups,
	};
}
