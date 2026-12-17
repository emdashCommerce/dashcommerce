/**
 * Vendor settings link: emailed when the operator sends a vendor the link
 * to their settings page (payout country, shipping rules, coupons). The
 * link carries the vendor's signed token and is sent to nobody else.
 */

import type { PluginContext } from "emdash";
import type { Vendor } from "../types";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeVendorSettingsLinkInput {
	vendor: Vendor;
	url: string;
	/** Epoch milliseconds. */
	expiresAt: number;
	siteName: string;
	/** `approved`: the welcome a vendor gets when their application is approved. */
	variant?: "settings" | "approved";
}

export function composeVendorSettingsLink(input: ComposeVendorSettingsLinkInput): ComposedEmail {
	const { vendor, url, siteName } = input;
	const approved = input.variant === "approved";
	// An approved applicant's address is unverified (open signup approves at once): no applicant text.
	const greeting = approved ? "there" : vendor.name || "there";
	const subject = approved
		? `You can start selling on ${siteName}`
		: `Your seller settings on ${siteName}`;
	const until = new Date(input.expiresAt).toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
	});

	const text = [
		`Hi ${greeting},`,
		"",
		...(approved
			? [
					`Welcome to ${siteName}. To open your shop, use this link to:`,
					"- choose where you are paid,",
					"- set up payouts with Stripe,",
					"- add where you ship and what it costs.",
				]
			: [
					`Use this link to manage how you sell on ${siteName}: where you are paid, where you`,
					"ship and what it costs, and your coupons.",
				]),
		"",
		`Open your settings: ${url}`,
		"",
		`The link works until ${until} and is yours alone, so do not forward it. A newer`,
		"link replaces this one.",
		"",
		`— ${siteName}`,
	].join("\n");

	const body = `
	<h1>${approved ? "You can start selling" : "Your seller settings"}</h1>
	<p>Hi ${escapeHtml(greeting)},</p>
	${
		approved
			? `<p>Welcome to <strong>${escapeHtml(siteName)}</strong>. To open your shop, use this link to:</p>
	<ul><li>choose where you are paid,</li><li>set up payouts with Stripe,</li><li>add where you ship and what it costs.</li></ul>`
			: `<p>Use this link to manage how you sell on <strong>${escapeHtml(siteName)}</strong>: where you are paid, where you ship and what it costs, and your coupons.</p>`
	}
	<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(url)}">${approved ? "Set up your shop" : "Open your settings"}</a></p>
	<p class="muted" style="margin-top:16px;">The link works until ${escapeHtml(until)} and is yours alone, so do not forward it. A newer link replaces this one.</p>`;

	return {
		subject,
		text,
		html: renderHtml({
			siteName,
			preheader: approved
				? `Set up your shop on ${siteName}`
				: `Manage how you sell on ${siteName}`,
			body,
		}),
	};
}

/** Whether the link was handed to a mail transport. */
export async function sendVendorSettingsLink(
	ctx: PluginContext,
	vendor: Vendor,
	url: string,
	expiresAt: number,
	variant: "settings" | "approved" = "settings",
): Promise<boolean> {
	if (!ctx.email || !vendor.email) return false;
	try {
		const { subject, text, html } = composeVendorSettingsLink({
			vendor,
			url,
			expiresAt,
			siteName: ctx.site.name,
			variant,
		});
		await ctx.email.send({ to: vendor.email, subject, text, html });
		return true;
	} catch (err) {
		ctx.log.warn("Failed to send vendor settings link email", {
			vendorId: vendor.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return false;
	}
}
