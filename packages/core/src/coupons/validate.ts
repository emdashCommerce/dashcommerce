/**
 * Coupon validation + discount resolution.
 *
 * A coupon is applicable to a cart iff:
 *   - `status === "active"`
 *   - Within `startsAt`/`endsAt` window (or those fields absent)
 *   - `minAmount` ≤ cart.subtotal ≤ `maxAmount` (currency-matched)
 *   - Currency scope matches (for fixed-amount types)
 *   - At least one cart line matches product/category inclusion filters
 *   - No excluded products/categories are in cart (only a hard block if
 *     `individualUse` applies; otherwise they're skipped during resolve)
 *   - Global `usageLimit` not exceeded
 *   - Per-customer `usageLimitPerCustomer` not exceeded (caller passes count)
 *   - If `excludeSaleItems`, cart has something at full price
 *   - If `individualUse`, cart has no other coupons
 *
 * On a marketplace the cart a coupon is checked against, and takes its
 * discount from, is its owner's lines only (`Coupon.vendorId`, or the
 * platform's own lines when unset). A cart of other sellers' lines only
 * refuses it.
 *
 * Discount resolution returns the `Money` value to subtract from cart total,
 * and what that takes off each line.
 */

import { money, percent as pct, type Money, zero, CurrencyMismatchError, divide } from "../money";
import type { AppliedCoupon, CartLineItem, CartState, Coupon, DiscountType } from "../types";

export interface CouponValidationContext {
	cart: CartState;
	/** Whether vendors sell for themselves here (`isMarketplace`). */
	marketplace?: boolean;
	/**
	 * Slugs of categories attached to each product in cart, keyed by productId.
	 * Plugin's caller is responsible for populating this via `ctx.content`.
	 */
	productCategories?: Record<string, string[]>;
	/** How often this customer has used this coupon; unset while the cart has no email. */
	usageByCustomer?: number;
}

export type ValidationResult = { ok: true } | { ok: false; reason: string };

/**
 * The cart as a coupon sees it on a marketplace: its owner's lines and their
 * subtotal. A coupon never moves money between sellers.
 */
function ownersCart(coupon: Coupon, cart: CartState): CartState {
	const items = cart.items.filter(
		(item) => (item.vendorId || undefined) === (coupon.vendorId || undefined),
	);
	const subtotal = items.reduce((sum, item) => sum + item.lineSubtotal.amount, 0);
	return { ...cart, items, subtotal: money(cart.currency, subtotal) };
}

/** Without the lines on sale, for a coupon that leaves them out. */
function fullPriceCart(coupon: Coupon, cart: CartState): CartState {
	if (!coupon.excludeSaleItems) return cart;
	const items = cart.items.filter((item) => !item.onSale);
	const subtotal = items.reduce((sum, item) => sum + item.lineSubtotal.amount, 0);
	return { ...cart, items, subtotal: money(cart.currency, subtotal) };
}

export function validateCoupon(coupon: Coupon, ctx: CouponValidationContext): ValidationResult {
	// A vendor's coupon is theirs to give only where they sell for themselves.
	// Without a marketplace the platform would bear it, on every line.
	if (coupon.vendorId && !ctx.marketplace) {
		return { ok: false, reason: "Coupon does not apply to any item in cart." };
	}
	const cart = ctx.marketplace ? ownersCart(coupon, ctx.cart) : ctx.cart;

	if (coupon.status !== "active") return { ok: false, reason: "Coupon inactive." };

	const now = Date.now();
	if (coupon.startsAt && Date.parse(coupon.startsAt) > now) {
		return { ok: false, reason: "Coupon not yet active." };
	}
	if (coupon.endsAt && Date.parse(coupon.endsAt) < now) {
		return { ok: false, reason: "Coupon expired." };
	}

	// Currency scope: fixed_* requires an explicit currency matching the cart
	if (
		(coupon.discountType === "fixed_cart" || coupon.discountType === "fixed_product") &&
		coupon.currency &&
		coupon.currency !== cart.currency
	) {
		return {
			ok: false,
			reason: `Coupon is in ${coupon.currency}; cart is in ${cart.currency}.`,
		};
	}

	// An empty cart takes any coupon, as it always has.
	if (ctx.marketplace && ctx.cart.items.length > 0 && cart.items.length === 0) {
		return { ok: false, reason: "Coupon does not apply to any item in cart." };
	}

	if (coupon.minAmount && cart.subtotal.amount < coupon.minAmount.amount) {
		return { ok: false, reason: "Cart subtotal below coupon minimum." };
	}
	if (coupon.maxAmount && cart.subtotal.amount > coupon.maxAmount.amount) {
		return { ok: false, reason: "Cart subtotal above coupon maximum." };
	}

	if (coupon.usageLimit !== undefined && coupon.usageCount >= coupon.usageLimit) {
		return { ok: false, reason: "Coupon usage limit reached." };
	}
	if (
		coupon.usageLimitPerCustomer !== undefined &&
		ctx.usageByCustomer !== undefined &&
		ctx.usageByCustomer >= coupon.usageLimitPerCustomer
	) {
		return { ok: false, reason: "You have already used this coupon." };
	}

	if (coupon.individualUse && cart.coupons.length > 0) {
		return { ok: false, reason: "This coupon cannot be combined with others." };
	}
	if (!coupon.individualUse && cart.coupons.some((c) => c.code === coupon.code)) {
		return { ok: false, reason: "Coupon already applied." };
	}

	const { items } = fullPriceCart(coupon, cart);
	if (cart.items.length > 0 && items.length === 0) {
		return { ok: false, reason: "Coupon does not apply to items on sale." };
	}

	const hasProductFilter = Boolean(
		coupon.includedProductIds?.length || coupon.includedCategorySlugs?.length,
	);
	if (hasProductFilter) {
		const anyMatch = items.some((item) => {
			if (coupon.includedProductIds?.includes(item.productId)) return true;
			if (coupon.includedCategorySlugs && ctx.productCategories) {
				const cats = ctx.productCategories[item.productId] ?? [];
				return cats.some((c) => coupon.includedCategorySlugs?.includes(c));
			}
			return false;
		});
		if (!anyMatch) {
			return { ok: false, reason: "Coupon does not apply to any item in cart." };
		}
	}

	return { ok: true };
}

function eligibleItems(
	coupon: Coupon,
	cart: CartState,
	productCategories?: Record<string, string[]>,
): CartLineItem[] {
	const eligible: CartLineItem[] = [];
	for (const item of cart.items) {
		if (coupon.excludedProductIds?.includes(item.productId)) continue;
		if (
			coupon.excludedCategorySlugs &&
			productCategories &&
			(productCategories[item.productId] ?? []).some((c) =>
				coupon.excludedCategorySlugs?.includes(c),
			)
		) {
			continue;
		}
		// If inclusion filters exist, limit to matching items only
		if (coupon.includedProductIds?.length || coupon.includedCategorySlugs?.length) {
			const include =
				coupon.includedProductIds?.includes(item.productId) ||
				(coupon.includedCategorySlugs &&
					productCategories &&
					(productCategories[item.productId] ?? []).some((c) =>
						coupon.includedCategorySlugs?.includes(c),
					));
			if (!include) continue;
		}
		eligible.push(item);
	}
	return eligible;
}

/**
 * Compute the `AppliedCoupon` entry that should be placed on the cart.
 * Throws `CurrencyMismatchError` when the coupon currency does not match.
 *
 * Pass `marketplace` (`isMarketplace`) so the discount is taken from the
 * coupon owner's lines only.
 */
export function resolveDiscount(
	coupon: Coupon,
	fullCart: CartState,
	productCategories?: Record<string, string[]>,
	marketplace = false,
): AppliedCoupon {
	// An owned coupon is measured on its owner's lines whatever the caller says.
	const cart = fullPriceCart(
		coupon,
		marketplace || coupon.vendorId ? ownersCart(coupon, fullCart) : fullCart,
	);
	const cc = cart.currency;

	// Currency check for fixed-value coupons
	if (
		(coupon.discountType === "fixed_cart" || coupon.discountType === "fixed_product") &&
		coupon.currency &&
		coupon.currency !== cc
	) {
		throw new CurrencyMismatchError(coupon.currency, cc);
	}

	const discountType: DiscountType = coupon.discountType;
	const eligible = eligibleItems(coupon, cart, productCategories);
	const eligibleSubtotal = money(
		cc,
		eligible.reduce((sum, item) => sum + item.lineSubtotal.amount, 0),
	);

	let discountAmount: Money;
	let freeShipping = false;

	switch (discountType) {
		case "percent_cart":
			discountAmount = pct(cart.subtotal, coupon.discountValue);
			break;
		case "fixed_cart":
			discountAmount = money(cc, Math.min(coupon.discountValue, cart.subtotal.amount));
			break;
		case "percent_product":
			discountAmount = pct(eligibleSubtotal, coupon.discountValue);
			break;
		case "fixed_product":
			discountAmount = money(cc, Math.min(coupon.discountValue, eligibleSubtotal.amount));
			break;
		case "free_shipping":
			discountAmount = zero(cc);
			freeShipping = true;
			break;
	}

	// The lines the amount above was measured on, each bearing its share. A
	// negative amount is never valid and is left unplaced, so no split takes it.
	const lines =
		discountType === "percent_product" || discountType === "fixed_product" ? eligible : cart.items;
	const shares =
		discountAmount.amount > 0
			? divide(
					discountAmount.amount,
					lines.map((item) => item.lineSubtotal.amount),
					"discount",
				)
			: [];
	const lineDiscounts: Record<string, number> = {};
	lines.forEach((item, index) => {
		const share = shares[index] ?? 0;
		if (share > 0) lineDiscounts[item.lineId] = share;
	});

	return {
		code: coupon.code,
		discountAmount,
		freeShipping,
		...(coupon.vendorId ? { vendorId: coupon.vendorId } : {}),
		lineDiscounts,
	};
}
