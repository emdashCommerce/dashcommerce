/**
 * "Your subscription link": a fresh link to the subscription's own page,
 * sent when a subscriber opens an expired one and asks for a new one. It
 * only ever goes to the email address on the subscription.
 */

import type { PluginContext } from "emdash";
import {
	loadStorefrontTextOverridesFromKv,
	t,
	type StorefrontTextMap,
} from "../astro/storefront-text";
import { subscriptionManageUrl } from "../subscriptions/tokens";
import type { Customer, Subscription } from "../types";
import { greet } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";
import { subscriptionProductTitle } from "./subscription-started";

export interface ComposeSubscriptionLinkInput {
	customer: Pick<Customer, "firstName">;
	productTitle: string;
	siteName: string;
	manageUrl: string;
	text?: StorefrontTextMap;
}

export function composeSubscriptionLink(input: ComposeSubscriptionLinkInput): ComposedEmail {
	const { customer, productTitle, siteName, manageUrl, text } = input;
	const vars = { product: productTitle, site: siteName };
	const button = t("email.subscriptionLink.button", text);

	const textBody = [
		greet(customer.firstName, text),
		"",
		t("email.subscriptionLink.body", text, vars),
		"",
		`${button}: ${manageUrl}`,
		"",
		`— ${siteName}`,
	].join("\n");

	const body = `
	<h1>${escapeHtml(t("email.subscriptionLink.heading", text))}</h1>
	<p>${escapeHtml(greet(customer.firstName, text))}</p>
	<p>${escapeHtml(t("email.subscriptionLink.body", text, vars))}</p>
	<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(manageUrl)}">${escapeHtml(button)}</a></p>`;

	return {
		subject: t("email.subscriptionLink.subject", text, vars),
		text: textBody,
		html: renderHtml({
			siteName,
			preheader: t("email.subscriptionLink.body", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}

/**
 * Email a fresh 7-day link to the customer on file. Returns whether an
 * email went out. Never throws: the caller answers the same either way, so
 * the page reveals nothing about the subscription's owner.
 */
export async function sendSubscriptionLink(
	ctx: PluginContext,
	sub: Subscription,
): Promise<boolean> {
	if (!ctx.email || !sub.customerId) return false;
	try {
		const customer = await (
			ctx.storage as unknown as {
				customers: { get(id: string): Promise<Customer | null> };
			}
		).customers.get(sub.customerId);
		if (!customer?.email) return false;
		const { subject, text, html } = composeSubscriptionLink({
			customer,
			productTitle: await subscriptionProductTitle(ctx, sub),
			siteName: ctx.site.name,
			manageUrl: await subscriptionManageUrl(ctx, sub),
			text: await loadStorefrontTextOverridesFromKv(ctx.kv),
		});
		await ctx.email.send({ to: customer.email, subject, text, html });
		return true;
	} catch (err) {
		ctx.log.warn("Subscription link email failed", {
			subscriptionId: sub.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return false;
	}
}
