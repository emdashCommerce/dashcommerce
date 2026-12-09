import { money } from "../money";
import type { Money, Subscription } from "../types";

/**
 * What each period of a subscription charges, everything included: the
 * items, their tax and shipping. Rows saved before `renewalAmount` was
 * recorded fall back to the item price times the quantity.
 */
export function renewalAmountOf(
	sub: Pick<Subscription, "renewalAmount" | "unitAmount" | "quantity">,
): Money {
	return (
		sub.renewalAmount ??
		money(sub.unitAmount.currency, sub.unitAmount.amount * Math.max(1, sub.quantity || 1))
	);
}
