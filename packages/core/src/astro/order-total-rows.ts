/**
 * The rows above an order's total, as the receipt email lists them:
 * subtotal, the discount and shipping when above zero, then the tax rows.
 * The thank-you page and the admin order page use these so the three
 * never disagree. The total itself is left to each page.
 */

import { t, type StorefrontTextMap } from "./storefront-text";
import { type TaxLineLike, taxRows } from "./tax-rows";

interface Money {
	currency: string;
	amount: number;
}

export interface OrderTotalsLike {
	subtotal: Money;
	discountTotal: Money;
	shippingTotal: Money;
	taxTotal: Money;
	taxLines?: TaxLineLike[];
	inclusiveTax?: unknown;
}

export interface OrderTotalRow {
	label: string;
	amount: Money;
	/** Taken off the total (the discount): shown with a minus sign. */
	deducted?: boolean;
}

export function orderTotalRows(order: OrderTotalsLike, text?: StorefrontTextMap): OrderTotalRow[] {
	const rows: OrderTotalRow[] = [{ label: t("cart.subtotal", text), amount: order.subtotal }];
	if (order.discountTotal.amount > 0) {
		rows.push({ label: t("cart.discount", text), amount: order.discountTotal, deducted: true });
	}
	if (order.shippingTotal.amount > 0) {
		rows.push({ label: t("cart.shipping", text), amount: order.shippingTotal });
	}
	rows.push(...taxRows(order.taxLines, order.taxTotal, Boolean(order.inclusiveTax), text));
	return rows;
}
