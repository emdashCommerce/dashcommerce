/**
 * Counter sale paid by link ("Pay on their phone"): the payment link,
 * emailed to the customer when staff entered their email. It carries only
 * the total, the shop's name and the provider's link.
 */

import type { PluginContext } from "emdash";
import {
	interpolate,
	loadStorefrontTextOverridesFromKv,
	t,
	type StorefrontTextMap,
} from "../astro/storefront-text";
import type { Money } from "../money";
import { formatMoney } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeCounterLinkInput {
	url: string;
	total: Money;
	siteName: string;
	text?: StorefrontTextMap;
}

export function composeCounterPaymentLink(input: ComposeCounterLinkInput): ComposedEmail {
	const { url, total, siteName, text } = input;
	const amount = formatMoney(total);
	const vars = { amount, site: siteName };
	const subject = t("email.counterLink.subject", text, vars);
	const done = t("email.counterLink.done", text);
	const lines = [t("email.counterLink.intro", text, vars), "", url, "", done, "", `— ${siteName}`];
	const intro = interpolate(escapeHtml(t("email.counterLink.intro", text)), {
		amount: `<strong>${escapeHtml(amount)}</strong>`,
		site: escapeHtml(siteName),
	});
	const body = `
	<h1>${escapeHtml(t("email.counterLink.heading", text, vars))}</h1>
	<p>${intro}</p>
	<p><a href="${escapeHtml(url)}">${escapeHtml(t("email.counterLink.button", text, vars))}</a></p>
	<p class="muted">${escapeHtml(url)}</p>
	<p class="muted">${escapeHtml(done)}</p>`;
	return {
		subject,
		text: lines.join("\n"),
		html: renderHtml({ siteName, preheader: subject, body }),
	};
}

/**
 * Send the link with the shop's EmDash email. Returns whether it went: a
 * failure is logged and shown on the counter page, never fatal to the sale.
 */
export async function sendCounterPaymentLink(
	ctx: PluginContext,
	input: { to: string; url: string; total: Money },
): Promise<boolean> {
	if (!ctx.email) return false;
	try {
		const { subject, text, html } = composeCounterPaymentLink({
			url: input.url,
			total: input.total,
			siteName: ctx.site.name,
			text: await loadStorefrontTextOverridesFromKv(ctx.kv),
		});
		await ctx.email.send({ to: input.to, subject, text, html });
		return true;
	} catch (err) {
		ctx.log.warn("Counter sale: couldn't email the payment link", {
			error: err instanceof Error ? err.message : String(err),
		});
		return false;
	}
}
