/**
 * Vendor payout notification — fires on Stripe `payout.paid` for a
 * connected account. Sent only for the first persisted record per
 * `stripePayoutId` (the webhook can fire multiple times on status
 * updates; we pin the send to the KV marker to avoid duplicate emails).
 */

import type { PluginContext } from "emdash";
import { loadStorefrontTextOverridesFromKv, t, type StorefrontTextMap } from "../astro/storefront-text";
import type { Vendor, VendorPayout } from "../types";
import { formatMoney } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeVendorPayoutInput {
	vendor: Vendor;
	payout: VendorPayout;
	siteName: string;
	dashboardUrl?: string;
	text?: StorefrontTextMap;
}

export function composeVendorPayout(
	input: ComposeVendorPayoutInput,
): ComposedEmail {
	const { vendor, payout, siteName, dashboardUrl, text } = input;
	const name = vendor.name || t("email.vendor.there", text);

	const arrival = payout.arrivalDate
		? new Date(payout.arrivalDate).toLocaleDateString("en-US", {
				year: "numeric",
				month: "long",
				day: "numeric",
			})
		: null;

	const vars = {
		name,
		amount: formatMoney(payout.amount),
		date: arrival ?? "",
		url: dashboardUrl ?? "",
		site: siteName,
	};
	const subject = t("email.payout.subject", text, vars);

	const textBody = [
		t("email.vendor.hi", text, vars),
		"",
		t("email.payout.body", text, vars),
		arrival ? t("email.payout.arrival", text, vars) : "",
		dashboardUrl ? t("email.payout.history", text, vars) : "",
		"",
		`— ${siteName}`,
	]
		.filter((l) => l !== "")
		.join("\n");

	const body = `
	<h1>${escapeHtml(t("email.payout.heading", text))}</h1>
	<p>${escapeHtml(t("email.vendor.hi", text, vars))}</p>
	<p>${escapeHtml(t("email.payout.body", text, vars))}</p>
	${arrival ? `<p class="muted">${escapeHtml(t("email.payout.arrival", text, vars))}</p>` : ""}
	${dashboardUrl ? `<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(dashboardUrl)}">${escapeHtml(t("email.vendor.openDashboard", text))}</a></p>` : ""}`;

	return {
		subject,
		text: textBody,
		html: renderHtml({
			siteName,
			preheader: t("email.payout.preheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}

const SENT_KEY = (stripePayoutId: string) =>
	`state:vendorPayoutEmailSentAt:${stripePayoutId}`;

export async function sendVendorPayout(
	ctx: PluginContext,
	vendor: Vendor,
	payout: VendorPayout,
	dashboardUrl?: string,
): Promise<void> {
	if (!ctx.email) return;
	if (!vendor.email) return;
	if (payout.status !== "paid") return;
	const already = await ctx.kv.get<string>(SENT_KEY(payout.stripePayoutId));
	if (already) return;
	try {
		const { subject, text, html } = composeVendorPayout({
			vendor,
			payout,
			siteName: ctx.site.name,
			...(dashboardUrl ? { dashboardUrl } : {}),
			text: await loadStorefrontTextOverridesFromKv(ctx.kv),
		});
		await ctx.email.send({ to: vendor.email, subject, text, html });
		await ctx.kv.set(SENT_KEY(payout.stripePayoutId), new Date().toISOString());
	} catch (err) {
		ctx.log.warn("Failed to send vendor payout email", {
			vendorId: vendor.id,
			payoutId: payout.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
