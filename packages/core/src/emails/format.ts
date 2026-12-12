/**
 * Small formatting helpers shared across email composers. Separate from
 * money.ts so email code doesn't grow a dependency on the full pricing
 * engine — composers stay quick to import and easy to tree-shake.
 */

import { t, type StorefrontTextMap } from "../astro/storefront-text";
import { format as formatMoneyBase, type Money } from "../money";
import type { Address } from "../types";

export function formatMoney(m: Money): string {
	return formatMoneyBase(m);
}

export function formatAddress(a: Address): string {
	const name = [a.firstName, a.lastName].filter(Boolean).join(" ");
	const lines = [
		name,
		a.company,
		a.line1,
		a.line2,
		[a.city, a.region, a.postalCode].filter(Boolean).join(" "),
		a.country,
	].filter((s): s is string => !!s && s.trim().length > 0);
	return lines.join("\n");
}

/**
 * The name a counter sale writes on its order in place of the customer's
 * (see routes/counter.ts): order rows need an address, a counter sale has
 * none.
 */
export const COUNTER_STAND_IN_NAME = { firstName: "Counter", lastName: "sale" } as const;

/** The greeting for an order's billing name; no name for a counter sale's stand-in. */
export function greetAddress(
	a: { firstName?: string; lastName?: string },
	text?: StorefrontTextMap,
): string {
	const standIn =
		a.firstName === COUNTER_STAND_IN_NAME.firstName && a.lastName === COUNTER_STAND_IN_NAME.lastName;
	return greet(standIn ? undefined : a.firstName, text);
}

export function greet(firstName?: string, text?: StorefrontTextMap): string {
	return firstName
		? t("email.hiNamed", text, { name: firstName })
		: t("email.hi", text);
}
