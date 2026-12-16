/**
 * Vendor onboarding notifications.
 *
 *   - `vendor-invite`: emailed when the merchant starts onboarding for a
 *     vendor. Contains the short-TTL Stripe AccountLink.
 *   - `vendor-onboarded`: emailed on the first `account.updated` webhook
 *     where `charges_enabled` flips true (the vendor has finished KYC
 *     and can receive payouts).
 *
 * Both are composer-only; senders are wired from `vendors/onboarding.ts`
 * and `routes/webhook.ts` respectively.
 */

import type { PluginContext } from "emdash";
import { loadStorefrontTextOverridesFromKv, t, type StorefrontTextMap } from "../astro/storefront-text";
import type { Vendor } from "../types";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeVendorInviteInput {
	vendor: Vendor;
	onboardingUrl: string;
	siteName: string;
	text?: StorefrontTextMap;
}

export function composeVendorInvite(
	input: ComposeVendorInviteInput,
): ComposedEmail {
	const { vendor, onboardingUrl, siteName, text } = input;
	const name = vendor.name || t("email.vendor.there", text);
	const vars = { name, site: siteName };
	const subject = t("email.vendor.inviteSubject", text, vars);

	const textBody = [
		t("email.vendor.hi", text, vars),
		"",
		t("email.vendor.inviteBody", text, vars),
		"",
		`${t("email.vendor.complete", text)}: ${onboardingUrl}`,
		"",
		t("email.vendor.inviteExpire", text),
		"",
		`— ${siteName}`,
	].join("\n");

	const body = `
	<h1>${escapeHtml(t("email.vendor.inviteHeading", text))}</h1>
	<p>${escapeHtml(t("email.vendor.hi", text, vars))}</p>
	<p>${escapeHtml(t("email.vendor.inviteBody", text, vars))}</p>
	<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(onboardingUrl)}">${escapeHtml(t("email.vendor.complete", text))}</a></p>
	<p class="muted" style="margin-top:16px;">${escapeHtml(t("email.vendor.inviteExpire", text))}</p>`;

	return {
		subject,
		text: textBody,
		html: renderHtml({
			siteName,
			preheader: t("email.vendor.invitePreheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}

export async function sendVendorInvite(
	ctx: PluginContext,
	vendor: Vendor,
	onboardingUrl: string,
): Promise<void> {
	if (!ctx.email) return;
	try {
		const { subject, text, html } = composeVendorInvite({
			vendor,
			onboardingUrl,
			siteName: ctx.site.name,
			text: await loadStorefrontTextOverridesFromKv(ctx.kv),
		});
		await ctx.email.send({ to: vendor.email, subject, text, html });
	} catch (err) {
		ctx.log.warn("Failed to send vendor invite email", {
			vendorId: vendor.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

export interface ComposeVendorActivatedInput {
	vendor: Vendor;
	siteName: string;
	dashboardUrl?: string;
	text?: StorefrontTextMap;
}

export function composeVendorActivated(
	input: ComposeVendorActivatedInput,
): ComposedEmail {
	const { vendor, siteName, dashboardUrl, text } = input;
	const name = vendor.name || t("email.vendor.there", text);
	const vars = { name, site: siteName };
	const subject = t("email.vendor.activatedSubject", text, vars);

	const textBody = [
		t("email.vendor.hi", text, vars),
		"",
		t("email.vendor.activatedBody", text, vars),
		"",
		dashboardUrl ? `${t("email.vendor.openDashboard", text)}: ${dashboardUrl}` : "",
		"",
		`— ${siteName}`,
	]
		.filter((l) => l !== "")
		.join("\n");

	const body = `
	<h1>${escapeHtml(t("email.vendor.activatedHeading", text))}</h1>
	<p>${escapeHtml(t("email.vendor.hi", text, vars))}</p>
	<p>${escapeHtml(t("email.vendor.activatedBody", text, vars))}</p>
	${dashboardUrl ? `<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(dashboardUrl)}">${escapeHtml(t("email.vendor.openDashboard", text))}</a></p>` : ""}`;

	return {
		subject,
		text: textBody,
		html: renderHtml({
			siteName,
			preheader: t("email.vendor.activatedPreheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}

const ACTIVATED_KEY = (vendorId: string) =>
	`state:vendorActivatedEmailSentAt:${vendorId}`;

/**
 * Send activation email once per vendor. Intended to be called from the
 * `account.updated` webhook path when we detect `chargesEnabled` flipped
 * from false → true.
 */
export async function sendVendorActivated(
	ctx: PluginContext,
	vendor: Vendor,
	dashboardUrl?: string,
): Promise<void> {
	if (!ctx.email) return;
	if (!vendor.email) return;
	const already = await ctx.kv.get<string>(ACTIVATED_KEY(vendor.id));
	if (already) return;
	try {
		const { subject, text, html } = composeVendorActivated({
			vendor,
			siteName: ctx.site.name,
			...(dashboardUrl ? { dashboardUrl } : {}),
			text: await loadStorefrontTextOverridesFromKv(ctx.kv),
		});
		await ctx.email.send({ to: vendor.email, subject, text, html });
		await ctx.kv.set(ACTIVATED_KEY(vendor.id), new Date().toISOString());
	} catch (err) {
		ctx.log.warn("Failed to send vendor activated email", {
			vendorId: vendor.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
