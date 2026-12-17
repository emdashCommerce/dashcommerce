/**
 * Subscription renewal receipt — fires on Stripe `invoice.payment_succeeded`
 * for non-initial invoices (Stripe sets `billing_reason: "subscription_cycle"`
 * or `"subscription_update"`). The first invoice of a new subscription is
 * covered by the regular order receipt (checkout flow), so we intentionally
 * skip it here to avoid a duplicate on the very first paid period.
 */

import type { PluginContext } from "emdash";
import { loadStorefrontTextOverridesFromKv, t, type StorefrontTextMap } from "../astro/storefront-text";
import type { Customer, Subscription, SubscriptionInvoice } from "../types";
import { formatMoney, greet } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeRenewalInput {
	customer: Customer;
	subscription: Subscription;
	invoice: SubscriptionInvoice;
	siteName: string;
	portalUrl?: string;
	text?: StorefrontTextMap;
}

export function composeSubscriptionRenewed(
	input: ComposeRenewalInput,
): ComposedEmail {
	const { customer, subscription, invoice, siteName, portalUrl, text } = input;

	const nextBillDate = subscription.currentPeriodEnd
		? new Date(subscription.currentPeriodEnd).toLocaleDateString("en-US", {
				year: "numeric",
				month: "long",
				day: "numeric",
			})
		: null;

	const vars = { amount: formatMoney(invoice.amount), date: nextBillDate ?? "", site: siteName };
	const subject = t("email.renewal.subject", text, vars);

	const textBody = [
		greet(customer.firstName, text),
		"",
		t("email.renewal.body", text, vars),
		nextBillDate ? t("email.renewal.nextBill", text, vars) : "",
		portalUrl ? `${t("email.renewal.manage", text)}: ${portalUrl}` : "",
		"",
		`— ${siteName}`,
	]
		.filter((l) => l !== "")
		.join("\n");

	const body = `
	<h1>${escapeHtml(t("email.renewal.heading", text))}</h1>
	<p>${escapeHtml(greet(customer.firstName, text))}</p>
	<p>${escapeHtml(t("email.renewal.body", text, vars))}</p>
	${nextBillDate ? `<p class="muted">${escapeHtml(t("email.renewal.nextBill", text, vars))}</p>` : ""}
	${portalUrl ? `<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(portalUrl)}">${escapeHtml(t("email.renewal.manage", text))}</a></p>` : ""}`;

	return {
		subject,
		text: textBody,
		html: renderHtml({
			siteName,
			preheader: t("email.renewal.preheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}

/**
 * Low-level send wrapper. The caller is expected to have looked up
 * customer + subscription + invoice already.
 */
export async function sendSubscriptionRenewed(
	ctx: PluginContext,
	input: ComposeRenewalInput,
): Promise<void> {
	if (!ctx.email) return;
	try {
		const { subject, text, html } = composeSubscriptionRenewed({
			...input,
			text: input.text ?? (await loadStorefrontTextOverridesFromKv(ctx.kv)),
		});
		await ctx.email.send({ to: input.customer.email, subject, text, html });
	} catch (err) {
		ctx.log.warn("Failed to send subscription renewal email", {
			subscriptionId: input.subscription.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
