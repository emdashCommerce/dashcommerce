/**
 * The thank-you page and the admin order page show the same rows as the
 * receipt email: subtotal, discount and shipping when above zero, the tax
 * rows (marked as included for tax-inclusive prices), then the total.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderTotals as AdminOrderTotals } from "../src/admin/pages/OrderDetailPage";
import { orderTotalRows } from "../src/astro/order-total-rows";
import { OrderTotals as ThankYouOrderTotals } from "../src/astro/islands/OrderSummaryIsland";
import { composeOrderReceipt } from "../src/emails/receipt";
import { toPublicOrder } from "../src/routes/orders-public";
import type { Order } from "../src/types";

const kes = (amount: number) => ({ amount, currency: "KES" });

const withEverything = {
	id: "ord_1",
	orderNumber: "1001",
	status: "processing",
	customerEmail: "jane@example.com",
	currency: "KES",
	billingAddress: { firstName: "Jane", line1: "1 Secret St", city: "Nairobi", country: "KE" },
	shippingAddress: { firstName: "Jane", line1: "1 Secret St", city: "Nairobi", country: "KE" },
	subtotal: kes(100000),
	discountTotal: kes(10000),
	shippingTotal: kes(50000),
	taxLines: [
		{ label: "VAT", amount: kes(22400), rate: 16 },
		{ label: "County levy", amount: kes(2800), rate: 2 },
	],
	taxTotal: kes(25200),
	total: kes(165200),
	paidTotal: kes(165200),
	refundedTotal: kes(0),
} as unknown as Order;

const taxInclusive = {
	...withEverything,
	subtotal: kes(116000),
	discountTotal: kes(0),
	shippingTotal: kes(0),
	taxLines: [{ label: "VAT", amount: kes(16000), rate: 16 }],
	taxTotal: kes(16000),
	inclusiveTax: { rate: 16, label: "VAT" },
	total: kes(116000),
	paidTotal: kes(116000),
} as unknown as Order;

type Row = [label: string, value: string];

/** Tags dropped; Intl's no-break space after the currency code read as a space. */
const strip = (html: string) =>
	html
		.replace(/<[^>]+>/g, "")
		.replace(/\u00a0/g, " ")
		.trim();

/** The receipt's totals table: [label, amount] per row, the total last. */
function receiptRows(order: Order): Row[] {
	const { html } = composeOrderReceipt({ order, items: [], siteName: "My Shop" });
	return [
		...html.matchAll(
			/<tr(?: class="grand")?><td>([^<]*)<\/td><td class="amt">([^<]*)<\/td><\/tr>/g,
		),
	].map((m) => [strip(m[1]), strip(m[2])]);
}

/** Each row element's first child is the label, the rest the amount. */
function rowsOf(html: string, rowPattern: RegExp): Row[] {
	return [...html.matchAll(rowPattern)].map((m) => {
		const parts = m[1].match(/^<(span|strong)>(.*?)<\/\1>(.*)$/);
		if (!parts) throw new Error(`unexpected row: ${m[1]}`);
		return [strip(parts[2]), strip(parts[3])];
	});
}

function thankYouRows(order: Order): Row[] {
	const publicOrder = JSON.parse(JSON.stringify(toPublicOrder(order)));
	const html = renderToStaticMarkup(<ThankYouOrderTotals order={publicOrder} />);
	return rowsOf(html, /<p class="dc-row">(.*?)<\/p>/g);
}

function adminRows(order: Order): Row[] {
	const html = renderToStaticMarkup(<AdminOrderTotals order={order} />);
	return rowsOf(
		html,
		/<div style="display:flex;justify-content:space-between;gap:12px">(.*?)<\/div>/g,
	);
}

describe("order total rows", () => {
	it("list the receipt's rows above the total", () => {
		expect(orderTotalRows(withEverything)).toEqual([
			{ label: "Subtotal", amount: kes(100000) },
			{ label: "Discount", amount: kes(10000), deducted: true },
			{ label: "Shipping", amount: kes(50000) },
			{ label: "VAT 16%", amount: kes(22400) },
			{ label: "County levy 2%", amount: kes(2800) },
		]);
	});

	it("hide a zero discount and shipping and mark inclusive tax as included", () => {
		expect(orderTotalRows(taxInclusive)).toEqual([
			{ label: "Subtotal", amount: kes(116000) },
			{ label: "VAT 16% (included)", amount: kes(16000) },
		]);
	});
});

describe("thank-you page and admin order page match the receipt", () => {
	for (const [name, order] of [
		["an order with a coupon, shipping and tax", withEverything],
		["a tax-inclusive order", taxInclusive],
	] as const) {
		it(`for ${name}`, () => {
			const receipt = receiptRows(order);
			expect(receipt.at(-1)?.[0]).toBe("Total");

			// The thank-you page keeps its own total line below these rows.
			expect(thankYouRows(order)).toEqual(receipt.slice(0, -1));
			expect(adminRows(order)).toEqual(receipt);
		});
	}

	it("show the discount as taken off and the full total", () => {
		expect(receiptRows(withEverything)).toEqual([
			["Subtotal", "KES 1,000.00"],
			["Discount", "−KES 100.00"],
			["Shipping", "KES 500.00"],
			["VAT 16%", "KES 224.00"],
			["County levy 2%", "KES 28.00"],
			["Total", "KES 1,652.00"],
		]);
	});

	it("use the shop's own wording on the thank-you page", () => {
		const publicOrder = JSON.parse(JSON.stringify(toPublicOrder(withEverything)));
		const html = renderToStaticMarkup(
			<ThankYouOrderTotals order={publicOrder} text={{ "cart.subtotal": "Items" }} />,
		);
		expect(rowsOf(html, /<p class="dc-row">(.*?)<\/p>/g)[0]).toEqual(["Items", "KES 1,000.00"]);
	});

	it("don't add inclusive tax to the total", () => {
		expect(adminRows(taxInclusive)).toEqual([
			["Subtotal", "KES 1,160.00"],
			["VAT 16% (included)", "KES 160.00"],
			["Total", "KES 1,160.00"],
		]);
	});
});
