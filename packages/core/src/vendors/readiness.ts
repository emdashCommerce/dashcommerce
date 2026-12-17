/**
 * Whether a vendor's products can be bought right now.
 *
 * Checked when a product goes into the cart and again at checkout, so a
 * shopper finds out before they have filled in their details, and a vendor
 * suspended in between cannot be paid.
 */

import type { PluginContext } from "emdash";
import { DEFAULT_PAYMENT_PROVIDER_ID, getPaymentProvider } from "../payment-provider/registry";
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

/** What a shopper is told when their cart may hold one seller's items only. */
export const ONE_SELLER_PER_CART = {
	code: "one_seller_per_cart",
	error:
		"This shop takes one seller per order, and your cart has items from another seller. Check out that cart first, or start a new cart with this item.",
} as const;

/**
 * Whether vendors sell for themselves on this store right now. On Stripe
 * with Connect off there is no marketplace: the platform sells, ships and
 * discounts vendor products itself, as it always has.
 */
export async function isMarketplace(ctx: PluginContext): Promise<boolean> {
	const providerId =
		(await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
	return providerId !== "stripe" || (await connectEnabled(ctx));
}

/**
 * Whether a cart may hold one seller's lines only: one vendor's, or the
 * platform's own. True on a marketplace whose active provider cannot pay
 * several sellers from one checkout. A provider that splits one payment can,
 * unless it says otherwise.
 */
export async function oneSellerPerCart(ctx: PluginContext): Promise<boolean> {
	if (!(await isMarketplace(ctx))) return false;
	const providerId =
		(await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
	const capabilities = getPaymentProvider(providerId)?.capabilities;
	return !(capabilities?.multiSellerCheckout ?? capabilities?.splits);
}

/**
 * Why `vendor`'s products cannot be sold, or null when they can. `vendor`
 * is null when a product names a vendor that no longer exists.
 *
 * The payout account has to be with the store's active provider, because one
 * payment goes through one provider. Where there is no marketplace the
 * platform sells vendor products itself, so only a suspension blocks them.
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
	if (!(await isMarketplace(ctx))) return null;
	if (!vendor) return "missing";
	const providerId =
		(await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
	if (providerId === "stripe") {
		if (!vendor.stripeAccountId || !vendor.chargesEnabled) return "no_payout_account";
	} else {
		const account = vendor.paymentAccounts?.[providerId];
		if (account?.status !== "active" || !account.accountReference.trim()) {
			return "no_payout_account";
		}
	}
	return physical && !vendor.shippingRules?.length ? "no_shipping_rules" : null;
}
