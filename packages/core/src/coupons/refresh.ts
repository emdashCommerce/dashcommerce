/**
 * Re-validate and re-resolve applied coupons against the live cart.
 *
 * `recalculate` trusts `AppliedCoupon.discountAmount` as written. After line
 * changes (or at checkout) those amounts can be stale — e.g. a percent
 * coupon applied to a larger cart, then items removed, leaving an
 * oversized discount. Call `refreshAppliedCoupons` before recalculating.
 */

import type { PluginContext } from "emdash";
import { computeSubtotal } from "../cart/calculate";
import { zero } from "../money";
import type { AppliedCoupon, CartState, Coupon } from "../types";
import { isMarketplace } from "../vendors/readiness";
import { resolveDiscount, validateCoupon } from "./validate";

type CouponsStore = {
	query(opts: {
		where: Record<string, string>;
		limit: number;
	}): Promise<{ items: Array<{ id: string; data: Coupon }> }>;
};

function couponsStore(ctx: PluginContext): CouponsStore {
	return (ctx.storage as unknown as { coupons: CouponsStore }).coupons;
}

/**
 * How many orders with this email address have used the coupon. Undefined
 * while there is no address to go by, or no limit to check: a shopper often
 * enters the code first, so checkout asks again once it has the address.
 */
export async function couponUsageByCustomer(
	ctx: PluginContext,
	coupon: Coupon,
	customerEmail: string | undefined,
): Promise<number | undefined> {
	const email = customerEmail?.trim().toLowerCase();
	if (coupon.usageLimitPerCustomer === undefined || !email) return undefined;
	const { customers, coupon_usage } = ctx.storage as unknown as {
		customers: {
			query(opts: { where: { email: string }; limit: number }): Promise<{
				items: Array<{ id: string }>;
			}>;
		};
		coupon_usage: { count(where: Record<string, string>): Promise<number> };
	};
	const customer = (await customers.query({ where: { email }, limit: 1 })).items[0];
	if (!customer) return 0;
	return coupon_usage.count({ couponCode: coupon.code, customerId: customer.id });
}

/**
 * Pure helper: re-apply coupon definitions already in hand.
 * Used by unit tests and by the async storage-backed refresher.
 */
export function reapplyCoupons(
	coupons: Coupon[],
	cart: CartState,
	productCategories?: Record<string, string[]>,
	marketplace = false,
	usageByCustomer: Record<string, number> = {},
): AppliedCoupon[] {
	const subtotal = computeSubtotal(cart.items, cart.currency);
	const refreshed: AppliedCoupon[] = [];
	let working: CartState = {
		...cart,
		subtotal,
		coupons: [],
		discountTotal: zero(cart.currency),
	};

	for (const coupon of coupons) {
		const validation = validateCoupon(coupon, {
			cart: working,
			productCategories,
			marketplace,
			usageByCustomer: usageByCustomer[coupon.code],
		});
		if (!validation.ok) continue;
		try {
			const next = resolveDiscount(coupon, working, productCategories, marketplace);
			refreshed.push(next);
			working = { ...working, coupons: [...working.coupons, next] };
		} catch {
			continue;
		}
	}
	return refreshed;
}

/**
 * Load each applied coupon from storage, re-validate, and re-resolve
 * discount amounts. Invalid / expired / no-longer-applicable coupons
 * are dropped. Only the codes are read from the cart: each coupon's owner
 * and what it takes off each line come from the stored coupon again.
 */
export async function refreshAppliedCoupons(
	ctx: PluginContext,
	cart: CartState,
	productCategories?: Record<string, string[]>,
): Promise<CartState> {
	if (cart.coupons.length === 0) return cart;

	const definitions: Coupon[] = [];
	for (const applied of cart.coupons) {
		const result = await couponsStore(ctx).query({
			where: { code: applied.code.toUpperCase() },
			limit: 1,
		});
		const row = result.items[0];
		if (!row) continue;
		definitions.push({ ...row.data, id: row.id });
	}

	const usage: Record<string, number> = {};
	for (const coupon of definitions) {
		const count = await couponUsageByCustomer(ctx, coupon, cart.customerEmail);
		if (count !== undefined) usage[coupon.code] = count;
	}

	return {
		...cart,
		coupons: reapplyCoupons(definitions, cart, productCategories, await isMarketplace(ctx), usage),
	};
}
