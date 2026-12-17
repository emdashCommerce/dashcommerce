/**
 * How one payment is divided between the platform and the vendors.
 *
 * This is the only place the sum is done, for every payment provider. On a
 * vendor's lines the platform keeps its fee, charged on the discounted item
 * price, and nothing else: the vendor is paid their items less their part of
 * the discounts, plus their shipping and their tax, less the fee. The
 * platform's own lines carry no fee and no payout.
 */

import type { PluginContext } from "emdash";
import { money, percent as pct } from "../money";
import type { CartLineItem, CartState, SellerSplit } from "../types";
import { getVendor } from "./onboarding";

/**
 * Divide `amount` in proportion to `weights` by largest remainder: whole
 * parts that add up to `amount` exactly, the odd units going to the largest
 * fractions and then to the earliest part.
 */
function divide(amount: number, weights: number[], what: string): number[] {
	if (amount === 0) return weights.map(() => 0);
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	if (total <= 0 || !Number.isSafeInteger(amount * total)) {
		throw new Error(`The cart's ${what} cannot be divided between its sellers`);
	}
	const parts = weights.map((weight) => Math.floor((amount * weight) / total));
	const byRemainder = weights
		.map((weight, index) => ({ index, remainder: (amount * weight) % total }))
		.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
	let left = amount - parts.reduce((sum, part) => sum + part, 0);
	for (const { index } of byRemainder) {
		if (left <= 0) break;
		parts[index] = (parts[index] ?? 0) + 1;
		left -= 1;
	}
	return parts;
}

/**
 * The per-seller table for `cart`, one row per seller in the order their
 * lines appear: each vendor, and the platform when it has lines of its own.
 * `providerId` says whose payout account each vendor is paid into.
 *
 * `cart` must be the cart checkout has just repriced and recalculated from
 * stored records. Fees and payout accounts are read from the vendor records
 * here.
 *
 * A coupon on the cart records only its total, so discounts are divided over
 * every line in proportion to line subtotals. Tax is calculated on the cart
 * as a whole, so it is divided in proportion to what each seller is taxed
 * on. Stripe Tax is not known until Stripe has taken the payment, so it is
 * recorded as zero here.
 *
 * Throws with a merchant-readable message when a vendor is missing or has no
 * active payout account in the cart's currency, when a vendor would be paid
 * nothing, or when the rows do not add up to the cart total. The caller
 * refuses the checkout rather than charge.
 */
export async function computeSellerSplits(
	ctx: PluginContext,
	cart: CartState,
	providerId: string,
): Promise<SellerSplit[]> {
	const currency = cart.currency.trim().toUpperCase();
	if (!/^[A-Z]{3}$/u.test(currency)) {
		throw new Error("Cart currency must be an ISO 4217 code");
	}
	if (cart.total.currency.toUpperCase() !== currency) {
		throw new Error("Cart total currency does not match the cart currency");
	}
	if (!Number.isSafeInteger(cart.total.amount) || cart.total.amount < 0) {
		throw new Error("Cart total must be a non-negative safe integer in minor units");
	}
	let subtotal = 0;
	for (const item of cart.items) {
		if (item.lineSubtotal.currency.toUpperCase() !== currency) {
			throw new Error(`Cart line ${item.lineId} is not in ${currency}`);
		}
		if (!Number.isSafeInteger(item.lineSubtotal.amount) || item.lineSubtotal.amount < 0) {
			throw new Error(`Cart line ${item.lineId} has an invalid subtotal`);
		}
		subtotal += item.lineSubtotal.amount;
	}
	if (!Number.isSafeInteger(subtotal)) {
		throw new Error("Cart subtotal exceeds the safe integer range");
	}
	if (cart.discountTotal.amount > subtotal) {
		throw new Error("The cart's discounts are larger than its items");
	}

	const lineDiscounts = divide(
		cart.discountTotal.amount,
		cart.items.map((item) => item.lineSubtotal.amount),
		"discount",
	);
	const groups = new Map<string | undefined, { items: number; discount: number }>();
	cart.items.forEach((item: CartLineItem, index) => {
		const group = groups.get(item.vendorId || undefined) ?? { items: 0, discount: 0 };
		group.items += item.lineSubtotal.amount;
		group.discount += lineDiscounts[index] ?? 0;
		groups.set(item.vendorId || undefined, group);
	});

	const taxAppliesToShipping =
		(await ctx.kv.get<boolean>("settings:taxAppliesToShipping")) ?? false;
	const sellers = [...groups].map(([vendorId, group]) => {
		const shipping = vendorId
			? (cart.vendorShipping?.find((fee) => fee.vendorId === vendorId)?.amount.amount ?? 0)
			: (cart.shippingMethod?.amount.amount ?? 0);
		const net = group.items - group.discount;
		return { vendorId, ...group, shipping, taxedOn: net + (taxAppliesToShipping ? shipping : 0) };
	});
	// Tax included in the prices is already inside the items and shipping.
	const taxes = divide(
		cart.inclusiveTax ? 0 : cart.taxTotal.amount,
		sellers.map((seller) => seller.taxedOn),
		"tax",
	);

	const globalFeePercent = (await ctx.kv.get<number>("settings:connectPlatformFeePercent")) ?? 10;
	const splits: SellerSplit[] = [];
	let sum = 0;
	for (const [index, seller] of sellers.entries()) {
		const tax = taxes[index] ?? 0;
		const part = seller.items - seller.discount + seller.shipping + tax;
		sum += part;
		const amounts = {
			itemsSubtotal: money(currency, seller.items),
			discount: money(currency, seller.discount),
			shipping: money(currency, seller.shipping),
			tax: money(currency, tax),
		};
		if (!seller.vendorId) {
			splits.push({
				...amounts,
				platformFeePercent: 0,
				platformFee: money(currency, 0),
				vendorAmount: money(currency, 0),
			});
			continue;
		}

		const vendor = await getVendor(ctx, seller.vendorId);
		if (!vendor) {
			throw new Error(`Vendor ${seller.vendorId} referenced by the cart was not found`);
		}
		let accountReference: string;
		if (providerId === "stripe") {
			if (!vendor.stripeAccountId) {
				throw new Error(`Vendor ${vendor.name} has no Stripe account`);
			}
			if (!vendor.chargesEnabled) {
				throw new Error(
					`Vendor ${vendor.name} (${vendor.stripeAccountId}) cannot accept charges yet`,
				);
			}
			accountReference = vendor.stripeAccountId;
		} else {
			const account = vendor.paymentAccounts?.[providerId];
			if (!account || !account.accountReference.trim()) {
				throw new Error(
					`Vendor ${vendor.name} has no ${providerId} payout account. Add one in Vendors before taking a split payment.`,
				);
			}
			if (account.status !== "active") {
				throw new Error(
					`Vendor ${vendor.name}'s ${providerId} payout account is ${account.status}, not active`,
				);
			}
			if (account.currency && account.currency.toUpperCase() !== currency) {
				throw new Error(
					`Vendor ${vendor.name}'s ${providerId} account settles in ${account.currency}, but the cart is in ${currency}`,
				);
			}
			accountReference = account.accountReference.trim();
		}

		const feePercent = vendor.platformFeePercent > 0 ? vendor.platformFeePercent : globalFeePercent;
		if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 100) {
			throw new Error(`Vendor ${vendor.name} has an invalid platform fee percentage`);
		}
		const platformFee = pct(money(currency, seller.items - seller.discount), feePercent);
		const vendorAmount = part - platformFee.amount;
		if (!Number.isSafeInteger(vendorAmount) || vendorAmount <= 0) {
			throw new Error(
				`Vendor ${vendor.name}'s share must be positive; check the platform fee, the discount and the line prices`,
			);
		}
		splits.push({
			vendorId: vendor.id,
			...amounts,
			platformFeePercent: feePercent,
			platformFee,
			vendorAmount: money(currency, vendorAmount),
			accountReference,
		});
	}

	if (sum !== cart.total.amount) {
		throw new Error(
			`The sellers' amounts (${sum}) do not add up to the cart total (${cart.total.amount})`,
		);
	}
	return splits;
}
