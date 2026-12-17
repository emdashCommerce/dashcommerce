/**
 * Application received: sent to someone who applied to sell, when the store
 * approves each application. The approval itself is the settings link
 * email's "approved" variant.
 */

import type { PluginContext } from "emdash";
import type { VendorApplication } from "../types";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export function composeApplicationReceived(input: {
	shopName: string;
	siteName: string;
}): ComposedEmail {
	const { shopName, siteName } = input;
	const subject = `We got your application to sell on ${siteName}`;
	const text = [
		"Hi,",
		"",
		`Thanks for applying to sell ${shopName} on ${siteName}. We'll look at your`,
		"application and email you when we've decided.",
		"",
		`— ${siteName}`,
	].join("\n");
	const body = `
	<h1>We got your application</h1>
	<p>Thanks for applying to sell <strong>${escapeHtml(shopName)}</strong> on <strong>${escapeHtml(siteName)}</strong>.</p>
	<p>We'll look at your application and email you when we've decided.</p>`;
	return {
		subject,
		text,
		html: renderHtml({ siteName, preheader: `Your application to sell on ${siteName}`, body }),
	};
}

/** Whether the email was handed to a mail transport. */
export async function sendApplicationReceived(
	ctx: PluginContext,
	application: VendorApplication,
): Promise<boolean> {
	if (!ctx.email) return false;
	try {
		const { subject, text, html } = composeApplicationReceived({
			shopName: application.shopName,
			siteName: ctx.site.name,
		});
		await ctx.email.send({ to: application.email, subject, text, html });
		return true;
	} catch (err) {
		ctx.log.warn("Failed to send vendor application email", {
			applicationId: application.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return false;
	}
}
