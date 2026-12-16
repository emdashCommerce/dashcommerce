/**
 * Whether a vendor's products can be bought right now.
 *
 * Checked when a product goes into the cart and again at checkout, so a
 * shopper finds out before they have filled in their details, and a vendor
 * suspended in between cannot be paid.
 */

import type { PluginContext } from "emdash";
import { DEFAULT_PAYMENT_PROVIDER_ID } from "../payment-provider/registry";
import type { Vendor } from "../types";
import { connectEnabled } from "./split";

export type SellBlock = "suspended" | "missing" | "no_payout_account" | "no_shipping_rules";

/**
 * What a shopper is told. It does not say which vendor or why: that is
 * between the store and the vendor.
 */
export const SELLER_UNAVAILABLE = {
	code: "seller_unavailable",
	error: "This item's seller is not taking orders right now.",
} as const;

/**
 * Why `vendor`'s products cannot be sold, or null when they can. `vendor`
 * is null when a product names a vendor that no longer exists.
 *
 * The payout account has to be with the store's active provider, because one
 * payment goes through one provider. On Stripe with Connect off there is no
 * marketplace: the platform sells vendor products itself, as it always has.
 *
 * Pass `physical` when asking about a product that ships: its vendor also
 * needs at least one shipping rule.
 */
export async function vendorSellBlock(
	ctx: PluginContext,
	vendor: Vendor | null,
	physical = false,
): Promise<SellBlock | null> {
	if (vendor?.suspended) return "suspended";
	const providerId =
		(await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
	if (providerId === "stripe") {
		if (!(await connectEnabled(ctx))) return null;
		if (!vendor) return "missing";
		if (!vendor.stripeAccountId || !vendor.chargesEnabled) return "no_payout_account";
	} else {
		if (!vendor) return "missing";
		const account = vendor.paymentAccounts?.[providerId];
		if (account?.status !== "active" || !account.accountReference.trim()) {
			return "no_payout_account";
		}
	}
	return physical && !vendor.shippingRules?.length ? "no_shipping_rules" : null;
}
