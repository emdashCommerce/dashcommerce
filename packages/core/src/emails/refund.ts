/**
 * Refund receipt — fires on Stripe `charge.refunded` (see webhook
 * handler). One email per refund record.
 */

import type { PluginContext } from "emdash";
import { loadStorefrontTextOverridesFromKv, t, type StorefrontTextMap } from "../astro/storefront-text";
import { PAY_ON_DELIVERY } from "../orders/pay-on-delivery";
import type { Order, Refund } from "../types";
import { formatMoney, greetAddress } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeRefundInput {
	order: Order;
	refund: Refund;
	siteName: string;
	text?: StorefrontTextMap;
}

export function composeRefundReceipt(
	input: ComposeRefundInput,
): ComposedEmail {
	const { order, refund, siteName, text } = input;
	const vars = {
		orderNumber: order.orderNumber,
		amount: formatMoney(refund.amount),
		reason: refund.reason ?? "",
		site: siteName,
	};
	// The shop hands it back itself, so no bank takes days over it.
	const byHand = order.providerId === PAY_ON_DELIVERY;
	const subject = t("email.refund.subject", text, vars);

	const textBody = [
		greetAddress(order.billingAddress, text),
		"",
		t("email.refund.body", text, vars),
		refund.reason ? t("email.refund.reason", text, vars) : "",
		"",
		byHand ? "" : t("email.refund.timing", text),
		"",
		`— ${siteName}`,
	]
		.filter((l) => l !== "")
		.join("\n");

	const body = `
	<h1>${escapeHtml(t("email.refund.heading", text))}</h1>
	<p>${escapeHtml(greetAddress(order.billingAddress, text))}</p>
	<p>${escapeHtml(t("email.refund.body", text, vars))}</p>
	${refund.reason ? `<p class="muted">${escapeHtml(t("email.refund.reason", text, vars))}</p>` : ""}
	${byHand ? "" : `<p>${escapeHtml(t("email.refund.timing", text))}</p>`}
	<p class="muted" style="margin-top:24px;">${escapeHtml(t("email.refund.questions", text))}</p>`;

	return {
		subject,
		text: textBody,
		html: renderHtml({
			siteName,
			preheader: t("email.refund.preheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}

export async function sendRefundReceipt(
	ctx: PluginContext,
	order: Order,
	refund: Refund,
): Promise<void> {
	if (!ctx.email) return;
	try {
		const { subject, text, html } = composeRefundReceipt({
			order,
			refund,
			siteName: ctx.site.name,
			text: await loadStorefrontTextOverridesFromKv(ctx.kv),
		});
		await ctx.email.send({ to: order.customerEmail, subject, text, html });
	} catch (err) {
		ctx.log.warn("Failed to send refund receipt", {
			refundId: refund.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
