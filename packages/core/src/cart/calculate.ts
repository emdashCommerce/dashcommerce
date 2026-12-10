/**
 * Cart totals pipeline — pure functions, currency-aware.
 *
 *   line subtotals → subtotal
 *   subtotal − (coupon discounts) = taxable amount
 *   shipping from chosen method
 *   tax over (items + optionally shipping)
 *   total = subtotal − discounts + shipping + tax
 *
 * Results are written back onto the returned CartState (immutable — we
 * return a new object). Callers persist via `cart/store.save`.
 */

import { add, money, mul, percent as pct, sub, sum, zero } from "../money";
import type { Address, AppliedCoupon, CartLineItem, CartState, Money, TaxLine } from "../types";

/** The parts of an address table tax matches on. */
export type TaxAddress = Pick<Address, "country" | "region" | "postalCode">;

export interface PricingPolicy {
	taxMode: "flat" | "table" | "stripe_tax";
	flatTaxPercent?: number;
	taxAppliesToShipping?: boolean;
	/** Tax supplied by a trusted integration and already included in cart prices. */
	inclusiveTax?: { amount: Money; rate: number; label?: string };
	/** Called for "table" mode; returns tax lines given taxable base + context. */
	taxResolver?: (args: {
		base: Money;
		currency: string;
		shippingClassesInCart: string[];
		/** Where the order goes: the shipping address, or billing for digital carts. */
		address?: TaxAddress;
	}) => TaxLine[];
}

export function lineSubtotal(item: CartLineItem): Money {
	return mul(item.unitPrice, item.quantity);
}

export function computeSubtotal(items: CartLineItem[], currency: string): Money {
	if (items.length === 0) return zero(currency);
	return sum(items.map(lineSubtotal), currency);
}

export function computeDiscountTotal(coupons: AppliedCoupon[], currency: string): Money {
	if (coupons.length === 0) return zero(currency);
	return sum(
		coupons.map((c) => c.discountAmount),
		currency,
	);
}

export function computeShippingTotal(cart: Pick<CartState, "shippingMethod" | "currency">): Money {
	return cart.shippingMethod?.amount ?? zero(cart.currency);
}

export function computeTax(
	taxableAmount: Money,
	shipping: Money,
	policy: PricingPolicy,
	address?: TaxAddress,
): { lines: TaxLine[]; total: Money } {
	if (taxableAmount.amount < 0) {
		return { lines: [], total: zero(taxableAmount.currency) };
	}
	const base = policy.taxAppliesToShipping ? add(taxableAmount, shipping) : taxableAmount;
	if (policy.taxMode === "flat") {
		const rate = policy.flatTaxPercent ?? 0;
		if (rate === 0) return { lines: [], total: zero(base.currency) };
		const amount = pct(base, rate);
		const line: TaxLine = { label: "Tax", amount, rate };
		return { lines: [line], total: amount };
	}
	if (policy.taxMode === "table" && policy.taxResolver) {
		const lines = policy.taxResolver({
			base,
			currency: base.currency,
			shippingClassesInCart: [],
			address,
		});
		const total = lines.length
			? sum(
					lines.map((l) => l.amount),
					base.currency,
				)
			: zero(base.currency);
		return { lines, total };
	}
	// stripe_tax path resolves downstream during checkout, not here.
	return { lines: [], total: zero(base.currency) };
}

/**
 * Where the order goes, for table tax: the shipping address, or for a cart
 * of digital items only, the billing address (an old shipping address on
 * such a cart says nothing about where the customer is).
 */
function taxAddress(cart: CartState): TaxAddress | undefined {
	const digitalOnly = cart.items.length > 0 && cart.items.every((item) => item.isDigital === true);
	return digitalOnly
		? (cart.billingAddress ?? cart.shippingAddress)
		: (cart.shippingAddress ?? cart.billingAddress);
}

/**
 * Recompute totals for a cart. Does NOT re-fetch product prices — the caller
 * has already stamped `unitPrice` and `lineSubtotal` on each item by the
 * time we reach here. This keeps the function pure and fast.
 */
export function recalculate(
	cart: CartState,
	policy: PricingPolicy = { taxMode: "flat" },
): CartState {
	const cc = cart.currency;
	const subtotal = computeSubtotal(cart.items, cc);
	const discountTotal = computeDiscountTotal(cart.coupons, cc);
	const taxable = sub(subtotal, discountTotal);
	const shippingTotal = computeShippingTotal(cart);
	const beforeTaxTotal = add(sub(subtotal, discountTotal), shippingTotal);
	if (policy.inclusiveTax && policy.inclusiveTax.amount.currency !== cc) {
		throw new Error("Precalculated tax currency must match the cart currency.");
	}
	const { lines, total: taxTotal } = policy.inclusiveTax
		? {
				lines:
					policy.inclusiveTax.amount.amount > 0
						? [
								{
									label: policy.inclusiveTax.label ?? "Inclusive sales tax",
									amount: policy.inclusiveTax.amount,
									rate: policy.inclusiveTax.rate,
								},
							]
						: [],
				total: policy.inclusiveTax.amount,
			}
		: computeTax(taxable, shippingTotal, policy, taxAddress(cart));
	const total = policy.inclusiveTax ? beforeTaxTotal : add(beforeTaxTotal, taxTotal);
	return {
		...cart,
		subtotal,
		discountTotal,
		taxLines: lines,
		taxTotal,
		shippingTotal,
		total: money(cc, Math.max(0, total.amount)),
	};
}
