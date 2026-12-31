import type { PricingPolicy } from "../cart/calculate";
import { hasTrustedQuote } from "../cart/pricing-policy";
import type { CartState, Order } from "../types";

/**
 * `Order.providerId` of an order placed without paying: the shopper pays
 * whoever hands it over, and completing the order records that.
 */
export const PAY_ON_DELIVERY = "pay_on_delivery";

/** Nobody has recorded the money yet. */
export function isDueOnDelivery(order: Pick<Order, "providerId" | "paidAt">): boolean {
	return order.providerId === PAY_ON_DELIVERY && !order.paidAt;
}

/**
 * Whether this cart may be paid on delivery, if its shipping method allows it.
 * A download would go out unpaid, a vendor is paid out of an online payment and a
 * subscription needs a payment method. With Stripe Tax the total has no tax in it
 * until Stripe charges it.
 */
export function canPayOnDelivery(
	cart: Pick<CartState, "items" | "inclusiveTax">,
	policy: PricingPolicy,
): boolean {
	return (
		!cart.items.some((line) => line.isDigital || line.vendorId || line.subscriptionConfig) &&
		(policy.taxMode !== "stripe_tax" || hasTrustedQuote(policy, cart))
	);
}
