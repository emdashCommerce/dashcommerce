/**
 * Abandoned-cart nudge — fires from the hourly cron job in
 * `abandoned-cart/recover.ts`. Composes only; sending and state-flip
 * still live with the cron for single-responsibility.
 */

import { t, type StorefrontTextMap } from "../astro/storefront-text";
import type { CartState } from "../types";
import { formatMoney } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeAbandonedCartInput {
	cart: CartState;
	restoreUrl: string;
	siteName: string;
	text?: StorefrontTextMap;
}

export function composeAbandonedCart(
	input: ComposeAbandonedCartInput,
): ComposedEmail {
	const { cart, restoreUrl, siteName, text } = input;
	const itemCount = cart.items.reduce((s, it) => s + it.quantity, 0);
	const vars = { count: itemCount, site: siteName, total: formatMoney(cart.total), url: restoreUrl };
	const subjectKey = itemCount === 1 ? "email.abandoned.subjectOne" : "email.abandoned.subjectMany";
	const bodyKey = itemCount === 1 ? "email.abandoned.bodyOne" : "email.abandoned.bodyMany";

	const subject = t(subjectKey, text, vars);

	const textLines = [
		t("email.hi", text),
		"",
		t(bodyKey, text, vars),
		...cart.items.map((it) => `  • ${it.quantity} × ${it.title}`),
		"",
		t("email.abandoned.cartTotal", text, vars),
		"",
		t("email.abandoned.jumpBack", text, vars),
		"",
		t("email.abandoned.linkNote", text),
		"",
		`— ${siteName}`,
	];

	const itemRows = cart.items
		.map(
			(it) => `
				<tr>
					<td class="qty">${it.quantity}×</td>
					<td>${escapeHtml(it.title)}</td>
					<td class="amt">${escapeHtml(formatMoney(it.lineSubtotal))}</td>
				</tr>`,
		)
		.join("");

	const body = `
	<h1>${escapeHtml(t("email.abandoned.heading", text))}</h1>
	<p>${escapeHtml(t(bodyKey, text, { ...vars, site: siteName }))}</p>

	<table class="lines" role="presentation">${itemRows}</table>

	<table class="totals" role="presentation">
		<tr class="grand"><td>${escapeHtml(t("cart.total", text))}</td><td class="amt">${escapeHtml(formatMoney(cart.total))}</td></tr>
	</table>

	<p style="margin-top:20px;">
		<a class="btn" href="${escapeHtml(restoreUrl)}">${escapeHtml(t("email.abandoned.resume", text))}</a>
	</p>
	<p class="muted" style="margin-top:12px;">${escapeHtml(t("email.abandoned.linkNote", text))}</p>`;

	return {
		subject,
		text: textLines.join("\n"),
		html: renderHtml({
			siteName,
			preheader: t("email.abandoned.preheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}
