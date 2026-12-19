/**
 * Order receipt — fires on successful payment (PaymentIntent succeeded
 * or Checkout Session completed, both handled in `routes/webhook.ts`).
 *
 * Minimal buyer-facing content: greeting, order number, line items,
 * totals table, a link back to the order (if we can construct one).
 * The order detail URL is host-site specific; we accept it as an
 * optional prop so the caller can wire `/thank-you/{orderDraftId}`
 * or `/account/orders/{orderNumber}`.
 */

import type { PluginContext } from "emdash";
import {
	interpolate,
	loadStorefrontTextOverridesFromKv,
	t,
	type StorefrontTextMap,
} from "../astro/storefront-text";
import { taxRows } from "../astro/tax-rows";
import type { Order, OrderItem } from "../types";
import { formatMoney, greetAddress } from "./format";
import { escapeHtml, renderHtml } from "./layout";

interface ReceiptDownload {
	name: string;
	url: string;
}

export interface ComposeReceiptInput {
	order: Order;
	items: OrderItem[];
	siteName: string;
	viewOrderUrl?: string;
	downloads?: readonly ReceiptDownload[];
	text?: StorefrontTextMap;
}

export interface ComposedEmail {
	subject: string;
	text: string;
	html: string;
}

export function composeOrderReceipt(input: ComposeReceiptInput): ComposedEmail {
	const { order, items, siteName, viewOrderUrl, downloads = [], text } = input;
	const vars = {
		orderNumber: order.orderNumber,
		site: siteName,
		total: formatMoney(order.total),
		url: viewOrderUrl ?? "",
	};

	const subject = t("email.receipt.subject", text, vars);

	const textLines = [
		greetAddress(order.billingAddress, text),
		"",
		t("email.receipt.thanksText", text),
		"",
		`Order: ${order.orderNumber}`,
		...items.map((it) => `  ${it.quantity} × ${it.name} — ${formatMoney(it.total)}`),
		"",
		`${t("cart.subtotal", text)}: ${formatMoney(order.subtotal)}`,
	];
	if (order.discountTotal.amount > 0) {
		textLines.push(`${t("cart.discount", text)}: -${formatMoney(order.discountTotal)}`);
	}
	if (order.shippingTotal.amount > 0) {
		textLines.push(`${t("cart.shipping", text)}: ${formatMoney(order.shippingTotal)}`);
	}
	for (const row of taxRows(order.taxLines, order.taxTotal, Boolean(order.inclusiveTax), text)) {
		textLines.push(`${row.label}: ${formatMoney(row.amount)}`);
	}
	textLines.push(`${t("cart.total", text)}: ${formatMoney(order.total)}`);
	if (viewOrderUrl) {
		textLines.push("", t("email.receipt.viewOrderText", text, vars));
	}
	if (downloads.length) {
		textLines.push("", t("email.receipt.downloads", text), ...downloads.map(({ name, url }) => `${name}: ${url}`));
	}
	textLines.push("", `— ${siteName}`);

	const itemsRows = items
		.map(
			(it) => `
				<tr>
					<td class="qty">${it.quantity}×</td>
					<td>${escapeHtml(it.name)}</td>
					<td class="amt">${escapeHtml(formatMoney(it.total))}</td>
				</tr>`,
		)
		.join("");

	const totalRows: string[] = [
		`<tr><td>${escapeHtml(t("cart.subtotal", text))}</td><td class="amt">${escapeHtml(formatMoney(order.subtotal))}</td></tr>`,
	];
	if (order.discountTotal.amount > 0) {
		totalRows.push(
			`<tr><td>${escapeHtml(t("cart.discount", text))}</td><td class="amt">−${escapeHtml(formatMoney(order.discountTotal))}</td></tr>`,
		);
	}
	if (order.shippingTotal.amount > 0) {
		totalRows.push(
			`<tr><td>${escapeHtml(t("cart.shipping", text))}</td><td class="amt">${escapeHtml(formatMoney(order.shippingTotal))}</td></tr>`,
		);
	}
	for (const row of taxRows(order.taxLines, order.taxTotal, Boolean(order.inclusiveTax), text)) {
		totalRows.push(
			`<tr><td>${escapeHtml(row.label)}</td><td class="amt">${escapeHtml(formatMoney(row.amount))}</td></tr>`,
		);
	}
	totalRows.push(
		`<tr class="grand"><td>${escapeHtml(t("cart.total", text))}</td><td class="amt">${escapeHtml(formatMoney(order.total))}</td></tr>`,
	);

	const button = viewOrderUrl
		? `<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(viewOrderUrl)}">${escapeHtml(t("email.receipt.viewOrder", text))}</a></p>`
		: "";

	const downloadLinks = downloads.length
		? `<h2>${escapeHtml(t("email.receipt.downloads", text))}</h2><ul>${downloads
				.map(
					({ name, url }) =>
						`<li><a href="${escapeHtml(url)}" rel="noreferrer">${escapeHtml(name)}</a></li>`,
				)
				.join("")}</ul>`
		: "";

	const body = `
	<h1>${escapeHtml(t("email.receipt.heading", text, vars))}</h1>
	<p>${escapeHtml(greetAddress(order.billingAddress, text))}</p>
	<p>${interpolate(escapeHtml(t("email.receipt.thanksHtml", text)), { total: `<strong>${escapeHtml(formatMoney(order.total))}</strong>` })}</p>

	<h2>${escapeHtml(t("email.receipt.items", text))}</h2>
	<table class="lines" role="presentation">${itemsRows}</table>

	<h2>${escapeHtml(t("email.receipt.summary", text))}</h2>
	<table class="totals" role="presentation">${totalRows.join("")}</table>
${button}
${downloadLinks}
	<p class="muted" style="margin-top:24px;">${escapeHtml(t("email.receipt.questions", text))}</p>`;

	return {
		subject,
		text: textLines.join("\n"),
		html: renderHtml({
			siteName,
			preheader: t("email.receipt.preheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}

export async function sendOrderReceipt(
	ctx: PluginContext,
	order: Order,
	items: OrderItem[],
	viewOrderUrl?: string,
	downloads?: readonly ReceiptDownload[],
): Promise<void> {
	if (!ctx.email) {
		ctx.log.debug("No email provider — skipping order receipt", {
			orderId: order.id,
		});
		return;
	}
	try {
		const { subject, text, html } = composeOrderReceipt({
			order,
			items,
			siteName: ctx.site.name,
			...(viewOrderUrl ? { viewOrderUrl } : {}),
			downloads,
			text: await loadStorefrontTextOverridesFromKv(ctx.kv),
		});
		await ctx.email.send({ to: order.customerEmail, subject, text, html });
	} catch (err) {
		ctx.log.warn("Failed to send order receipt", {
			orderId: order.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
