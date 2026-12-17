/**
 * Dunning — subscription payment failed.
 *
 * Called from `subscriptions/dunning.ts::handleInvoicePaymentFailed`
 * after cooldown checks. Stripe handles the retry cadence; this message
 * is a courtesy heads-up so the customer updates their card.
 */

import { t, type StorefrontTextMap } from "../astro/storefront-text";
import type { Customer, Subscription, SubscriptionInvoice } from "../types";
import { formatMoney, greet } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeDunningInput {
	customer: Customer;
	subscription: Subscription;
	invoice: SubscriptionInvoice;
	siteName: string;
	portalUrl?: string;
	text?: StorefrontTextMap;
}

export function composeDunning(input: ComposeDunningInput): ComposedEmail {
	const { customer, invoice, siteName, portalUrl, text } = input;
	const vars = { amount: formatMoney(invoice.amount), count: invoice.attemptCount, site: siteName };

	const subject = t("email.dunning.subject", text);

	const textBody = [
		greet(customer.firstName, text),
		"",
		t("email.dunning.body", text, vars),
		"",
		t("email.dunning.attempt", text, vars),
		portalUrl ? `${t("email.dunning.update", text)}: ${portalUrl}` : "",
		"",
		`— ${siteName}`,
	]
		.filter((l) => l !== "")
		.join("\n");

	const body = `
	<h1>${escapeHtml(t("email.dunning.heading", text))}</h1>
	<p>${escapeHtml(greet(customer.firstName, text))}</p>
	<p>${escapeHtml(t("email.dunning.bodyHtml", text, vars))}</p>
	${portalUrl ? `<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(portalUrl)}">${escapeHtml(t("email.dunning.update", text))}</a></p>` : ""}
	<p class="muted" style="margin-top:16px;">${escapeHtml(t("email.dunning.retryNote", text, vars))}</p>`;

	return {
		subject,
		text: textBody,
		html: renderHtml({
			siteName,
			preheader: t("email.dunning.preheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}
