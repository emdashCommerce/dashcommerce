/**
 * New-order notification to each vendor with lines on the order: their
 * lines, where to ship them, and what they are paid, read from their row in
 * `order.sellerSplits`. It carries nothing of the other sellers, and of the
 * shopper only the ship-to name and address, when something of the vendor's
 * ships.
 *
 * Sent from `orders/create.ts` beside the receipt, so a repeated webhook
 * (which finds the order already there) does not send it again.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { nameWithOptions } from "../astro/item-options";
import type { Order, OrderItem, SellerSplit, Vendor } from "../types";
import { formatAddress, formatMoney } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeVendorOrderInput {
	vendor: Vendor;
	order: Order;
	/** The vendor's own lines. */
	items: OrderItem[];
	/** The vendor's own row of `order.sellerSplits`. */
	split: SellerSplit;
	siteName: string;
}

export function composeVendorOrder(input: ComposeVendorOrderInput): ComposedEmail {
	const { vendor, order, items, split, siteName } = input;
	const subject = `New order ${order.orderNumber} on ${siteName}`;
	const shipTo = items.some((it) => !it.isDigital) ? formatAddress(order.shippingAddress) : "";
	const hold =
		order.status === "on-hold"
			? "This order is on hold while the store reviews it. Do not ship it until the store confirms."
			: "";
	const payout: Array<[label: string, amount: string]> = [
		["Items", formatMoney(split.itemsSubtotal)],
		["Discount", `-${formatMoney(split.discount)}`],
		["Shipping", formatMoney(split.shipping)],
		["Tax", formatMoney(split.tax)],
		[`Platform fee (${split.platformFeePercent}%)`, `-${formatMoney(split.platformFee)}`],
		["Paid to you", formatMoney(split.vendorAmount)],
	];

	const text = [
		`Hi ${vendor.name || "there"},`,
		"",
		`You have a new order on ${siteName}.`,
		...(hold ? ["", hold] : []),
		"",
		`Order: ${order.orderNumber}`,
		...items.map((it) => `  ${it.quantity} × ${nameWithOptions(it)} — ${formatMoney(it.total)}`),
		...(shipTo ? ["", "Ship to:", shipTo] : []),
		"",
		...payout.map(([label, amount]) => `${label}: ${amount}`),
		"",
		`— ${siteName}`,
	].join("\n");

	const itemsRows = items
		.map(
			(it) => `
				<tr>
					<td class="qty">${it.quantity}×</td>
					<td>${escapeHtml(nameWithOptions(it))}</td>
					<td class="amt">${escapeHtml(formatMoney(it.total))}</td>
				</tr>`,
		)
		.join("");
	const payoutRows = payout
		.map(
			([label, amount], index) =>
				`<tr${index === payout.length - 1 ? ' class="grand"' : ""}><td>${escapeHtml(label)}</td><td class="amt">${escapeHtml(amount)}</td></tr>`,
		)
		.join("");

	const body = `
	<h1>New order ${escapeHtml(order.orderNumber)}</h1>
	<p>Hi ${escapeHtml(vendor.name || "there")},</p>
	<p>You have a new order on <strong>${escapeHtml(siteName)}</strong>.</p>
${hold ? `	<p><strong>${escapeHtml(hold)}</strong></p>` : ""}
	<h2>Your items</h2>
	<table class="lines" role="presentation">${itemsRows}</table>
${shipTo ? `	<h2>Ship to</h2>\n	<p>${escapeHtml(shipTo).replace(/\n/g, "<br />")}</p>` : ""}
	<h2>Your payout</h2>
	<table class="totals" role="presentation">${payoutRows}</table>`;

	return {
		subject,
		text,
		html: renderHtml({
			siteName,
			preheader: `Order ${order.orderNumber} — ${formatMoney(split.vendorAmount)} to you`,
			body,
		}),
	};
}

/** Email every vendor on `order` their part of it. One vendor's failure does not stop the next. */
export async function sendVendorOrders(
	ctx: PluginContext,
	order: Order,
	items: OrderItem[],
): Promise<void> {
	if (!ctx.email) return;
	const vendors = (ctx.storage as unknown as { vendors: StorageCollection<Vendor> }).vendors;
	for (const split of order.sellerSplits ?? []) {
		if (!split.vendorId) continue;
		try {
			const vendor = await vendors.get(split.vendorId);
			if (!vendor?.email) continue;
			const { subject, text, html } = composeVendorOrder({
				vendor,
				order,
				items: items.filter((it) => it.vendorId === split.vendorId),
				split,
				siteName: ctx.site.name,
			});
			await ctx.email.send({ to: vendor.email, subject, text, html });
		} catch (err) {
			ctx.log.warn("Failed to send vendor order email", {
				orderId: order.id,
				vendorId: split.vendorId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
}
