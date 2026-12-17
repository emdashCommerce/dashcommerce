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
}

export function composeVendorSettingsLink(input: ComposeVendorSettingsLinkInput): ComposedEmail {
	const { vendor, url, siteName } = input;
	const subject = `Your seller settings on ${siteName}`;
	const until = new Date(input.expiresAt).toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
	});

	const text = [
		`Hi ${vendor.name || "there"},`,
		"",
		`Use this link to manage how you sell on ${siteName}: where you are paid, where you`,
		"ship and what it costs, and your coupons.",
		"",
		`Open your settings: ${url}`,
		"",
		`The link works until ${until} and is yours alone, so do not forward it. A newer`,
		"link replaces this one.",
		"",
		`— ${siteName}`,
	].join("\n");

	const body = `
	<h1>Your seller settings</h1>
	<p>Hi ${escapeHtml(vendor.name || "there")},</p>
	<p>Use this link to manage how you sell on <strong>${escapeHtml(siteName)}</strong>: where you are paid, where you ship and what it costs, and your coupons.</p>
	<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(url)}">Open your settings</a></p>
	<p class="muted" style="margin-top:16px;">The link works until ${escapeHtml(until)} and is yours alone, so do not forward it. A newer link replaces this one.</p>`;

	return {
		subject,
		text,
		html: renderHtml({ siteName, preheader: `Manage how you sell on ${siteName}`, body }),
	};
}

/** Whether the link was handed to a mail transport. */
export async function sendVendorSettingsLink(
	ctx: PluginContext,
	vendor: Vendor,
	url: string,
	expiresAt: number,
): Promise<boolean> {
	if (!ctx.email || !vendor.email) return false;
	try {
		const { subject, text, html } = composeVendorSettingsLink({
			vendor,
			url,
			expiresAt,
			siteName: ctx.site.name,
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
