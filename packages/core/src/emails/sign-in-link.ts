/**
 * "Your sign-in link" — sent when a buyer asks to sign in to their store
 * account. Wired from `routes/account.ts`.
 */

import type { PluginContext } from "emdash";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeSignInLinkInput {
	siteName: string;
	url: string;
	minutes: number;
}

export function composeSignInLink(input: ComposeSignInLinkInput): ComposedEmail {
	const { siteName, url, minutes } = input;
	const subject = `Your sign-in link for ${siteName}`;
	const text = [
		`Sign in to your ${siteName} account:`,
		"",
		url,
		"",
		`The link expires in ${minutes} minutes and works once.`,
		"If you didn't ask to sign in, you can ignore this email.",
		"",
		`— ${siteName}`,
	].join("\n");
	const body = `
	<h1>Sign in to ${escapeHtml(siteName)}</h1>
	<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(url)}">Sign in</a></p>
	<p class="muted" style="margin-top:16px;">The link expires in ${minutes} minutes and works once. If you didn't ask to sign in, you can ignore this email.</p>`;
	return {
		subject,
		text,
		html: renderHtml({ siteName, preheader: `Your sign-in link for ${siteName}`, body }),
	};
}

export async function sendSignInLink(
	ctx: PluginContext,
	email: string,
	url: string,
	minutes: number,
): Promise<void> {
	if (!ctx.email) return;
	try {
		const { subject, text, html } = composeSignInLink({ siteName: ctx.site.name, url, minutes });
		await ctx.email.send({ to: email, subject, text, html });
	} catch (err) {
		ctx.log.warn("Failed to send sign-in link", {
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
