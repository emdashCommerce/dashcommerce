/**
 * Vendor shipping.
 *
 * A vendor ships their own physical lines for one fee per order, set by the
 * rule that covers the shopper's country. The store's zones and methods
 * cover the platform's own lines only.
 */

import type { PluginContext } from "emdash";
import { money } from "../money";
import type { CartLineItem, CartState, VendorShippingFee, VendorShippingRule } from "../types";
import { getVendor } from "./onboarding";
import { isMarketplace } from "./readiness";

/** The currencies a shipping rule may carry a fee in: the store's enabled ones. */
export async function storeCurrencies(ctx: PluginContext): Promise<string[]> {
	const enabled = await ctx.kv.get<string[]>("settings:enabledCurrencies");
	return enabled?.length
		? enabled
		: [(await ctx.kv.get<string>("settings:defaultCurrency")) ?? "USD"];
}

/**
 * Check rules before they are stored on a vendor. Returns the rules to
 * store, or a message saying which rule is wrong.
 */
export function parseShippingRules(
	input: unknown,
	currencies: readonly string[],
): { rules: VendorShippingRule[] } | { error: string } {
	if (!Array.isArray(input)) return { error: "shippingRules must be a list of rules" };
	const seen = new Set<string>();
	const rules: VendorShippingRule[] = [];
	for (const [index, raw] of input.entries()) {
		const at = `Shipping rule ${index + 1}`;
		const rule = (raw ?? {}) as { countries?: unknown; fee?: unknown };
		if (!Array.isArray(rule.countries) || rule.countries.length === 0) {
			return { error: `${at} needs at least one country` };
		}
		for (const country of rule.countries) {
			if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) {
				return {
					error: `${at}: ${JSON.stringify(country)} is not a two-letter upper-case country code`,
				};
			}
			if (seen.has(country)) return { error: `${at}: ${country} is listed more than once` };
			seen.add(country);
		}
		const fees =
			rule.fee && typeof rule.fee === "object" && !Array.isArray(rule.fee)
				? Object.entries(rule.fee)
				: [];
		if (fees.length === 0) return { error: `${at} needs at least one fee` };
		for (const [currency, fee] of fees) {
			if (!currencies.includes(currency)) {
				return {
					error: `${at}: ${currency} is not one of the store's currencies (${currencies.join(", ")})`,
				};
			}
			if (typeof fee !== "number" || !Number.isSafeInteger(fee) || fee < 0) {
				return {
					error: `${at}: the ${currency} fee must be a whole number of minor units, 0 or more`,
				};
			}
		}
		rules.push({ countries: [...rule.countries], fee: Object.fromEntries(fees) });
	}
	return { rules };
}

/**
 * The lines the store's own zones and methods ship: its own, and where there
 * is no marketplace the vendors' too.
 */
export async function platformShippedItems(
	ctx: PluginContext,
	items: CartLineItem[],
): Promise<CartLineItem[]> {
	return (await isMarketplace(ctx)) ? items.filter((item) => !item.vendorId) : items;
}

/** Each vendor's physical lines, when vendors ship their own. */
async function vendorPhysicalLines(
	ctx: PluginContext,
	items: CartLineItem[],
): Promise<Map<string, CartLineItem[]>> {
	const groups = new Map<string, CartLineItem[]>();
	if (!(await isMarketplace(ctx))) return groups;
	for (const item of items) {
		if (!item.vendorId || item.isDigital) continue;
		groups.set(item.vendorId, [...(groups.get(item.vendorId) ?? []), item]);
	}
	return groups;
}

/** A rule with no fee in `currency` does not apply in that currency. */
function feeIn(rule: VendorShippingRule | undefined, currency: string): number | null {
	const fee = rule?.fee?.[currency];
	return typeof fee === "number" && Number.isSafeInteger(fee) && fee >= 0 ? fee : null;
}

/**
 * Set `vendorShipping` and `unshippableLineIds` from the vendor records.
 * `recalculate` only adds up what is stored, so this runs whenever the
 * address, the lines or the coupons change and again at checkout.
 *
 * A vendor's own free-shipping coupon takes their fee to zero. The fee stays
 * on the cart as a zero, so the vendor still counts as shipping the lines.
 * Refresh the coupons first: their owners are read from the cart.
 */
export async function refreshVendorShipping(
	ctx: PluginContext,
	cart: CartState,
): Promise<CartState> {
	const next: CartState = { ...cart };
	delete next.vendorShipping;
	delete next.unshippableLineIds;
	const groups = await vendorPhysicalLines(ctx, cart.items);
	if (groups.size === 0) return next;
	// A method chosen while the cart still held one of the platform's own
	// physical lines would otherwise keep being charged.
	if (!cart.items.some((item) => !item.vendorId && !item.isDigital)) delete next.shippingMethod;
	const country = (cart.shippingAddress?.country ?? "").trim().toUpperCase();
	if (!country) return next;

	const free = new Set(
		cart.coupons.filter((coupon) => coupon.freeShipping).map((coupon) => coupon.vendorId),
	);
	const fees: VendorShippingFee[] = [];
	const unshippable: string[] = [];
	for (const [vendorId, lines] of groups) {
		const vendor = await getVendor(ctx, vendorId);
		const fee = feeIn(
			vendor?.shippingRules?.find((rule) => rule.countries.includes(country)),
			cart.currency,
		);
		if (!vendor || fee === null) unshippable.push(...lines.map((line) => line.lineId));
		else {
			const amount = money(cart.currency, free.has(vendorId) ? 0 : fee);
			fees.push({ vendorId, vendorName: vendor.name, amount });
		}
	}
	if (fees.length > 0) next.vendorShipping = fees;
	if (unshippable.length > 0) next.unshippableLineIds = unshippable;
	return next;
}

/**
 * Whether every vendor with physical lines has either a fee or a refusal on
 * the cart. Neither means the ship-to country is missing, and nothing may be
 * charged until it is known.
 */
export async function vendorShippingSettled(ctx: PluginContext, cart: CartState): Promise<boolean> {
	const charged = new Set((cart.vendorShipping ?? []).map((fee) => fee.vendorId));
	const refused = new Set(cart.unshippableLineIds ?? []);
	for (const [vendorId, lines] of await vendorPhysicalLines(ctx, cart.items)) {
		if (!charged.has(vendorId) && !lines.every((line) => refused.has(line.lineId))) return false;
	}
	return true;
}

/**
 * The countries every vendor with physical lines in `items` ships to in
 * `currency`, or null when no vendor ships any of the lines.
 */
export async function vendorShipToCountries(
	ctx: PluginContext,
	items: CartLineItem[],
	currency: string,
): Promise<Set<string> | null> {
	const vendorIds = [...(await vendorPhysicalLines(ctx, items)).keys()];
	if (vendorIds.length === 0) return null;
	const perVendor = await Promise.all(
		vendorIds.map(async (vendorId) => {
			const vendor = await getVendor(ctx, vendorId);
			return new Set(
				(vendor?.shippingRules ?? [])
					.filter((rule) => feeIn(rule, currency) !== null)
					.flatMap((rule) => rule.countries),
			);
		}),
	);
	const [first, ...rest] = perVendor;
	return new Set([...(first ?? [])].filter((country) => rest.every((ships) => ships.has(country))));
}
