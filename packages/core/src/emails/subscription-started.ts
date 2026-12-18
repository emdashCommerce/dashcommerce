/**
 * "Your subscription has started": sent once, when a subscription first has
 * a customer, on Stripe and on every provider. It carries a signed link to
 * the subscription's own page, so a subscriber can cancel without an
 * account and without asking the shop.
 */

import type { PluginContext } from "emdash";
import { intervalLabel } from "../astro/interval-label";
import {
	loadStorefrontTextOverridesFromKv,
	t,
	type StorefrontTextMap,
} from "../astro/storefront-text";
import { normalizeProductFields } from "../products/normalize";
import { renewalAmountOf } from "../subscriptions/renewal-amount";
import { subscriptionManageUrl } from "../subscriptions/tokens";
import type { Customer, Subscription } from "../types";
import { formatMoney, greet } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import type { ComposedEmail } from "./receipt";

export interface ComposeSubscriptionStartedInput {
	customer: Pick<Customer, "firstName">;
	subscription: Subscription;
	productTitle: string;
	siteName: string;
	manageUrl: string;
	text?: StorefrontTextMap;
	/** For tests: decides whether a trial end date is still ahead. */
	now?: Date;
}

function longDate(iso: string): string {
	return new Date(iso).toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
	});
}

export function composeSubscriptionStarted(input: ComposeSubscriptionStartedInput): ComposedEmail {
	const { customer, subscription: sub, productTitle, siteName, manageUrl, text } = input;
	const now = input.now ?? new Date();
	const inTrial = Boolean(sub.trialEndsAt && Date.parse(sub.trialEndsAt) > now.getTime());

	const vars = {
		product: productTitle,
		site: siteName,
		amount: formatMoney(renewalAmountOf(sub)),
		interval: intervalLabel(sub.interval, sub.intervalCount),
		date: longDate((inTrial ? sub.trialEndsAt : sub.currentPeriodEnd) ?? sub.currentPeriodEnd),
	};
	const when = inTrial
		? t("email.subscriptionStarted.trial", text, vars)
		: t("email.subscriptionStarted.nextBill", text, vars);
	const manage = t("email.subscriptionStarted.manage", text);

	const textBody = [
		greet(customer.firstName, text),
		"",
		t("email.subscriptionStarted.body", text, vars),
		when,
		"",
		`${manage}: ${manageUrl}`,
		"",
		`— ${siteName}`,
	].join("\n");

	const body = `
	<h1>${escapeHtml(t("email.subscriptionStarted.heading", text))}</h1>
	<p>${escapeHtml(greet(customer.firstName, text))}</p>
	<p>${escapeHtml(t("email.subscriptionStarted.body", text, vars))}</p>
	<p class="muted">${escapeHtml(when)}</p>
	<p style="margin-top:20px;"><a class="btn" href="${escapeHtml(manageUrl)}">${escapeHtml(manage)}</a></p>`;

	return {
		subject: t("email.subscriptionStarted.subject", text, vars),
		text: textBody,
		html: renderHtml({
			siteName,
			preheader: t("email.subscriptionStarted.preheader", text, vars),
			body,
			footer: escapeHtml(t("email.footer", text, { site: siteName })),
		}),
	};
}

/** The subscribed product's name, or the shop's name if it is gone. */
export async function subscriptionProductTitle(
	ctx: PluginContext,
	sub: Pick<Subscription, "productId">,
): Promise<string> {
	const product =
		ctx.content && sub.productId ? await ctx.content.get("products", sub.productId) : null;
	const title = product
		? normalizeProductFields(product.data as Record<string, unknown>).title
		: "";
	return title || ctx.site.name;
}

/** Set once the email has gone out, so later webhooks send no second one. */
export const subscriptionStartedSentKey = (subscriptionId: string) =>
	`state:subStartedEmailSent:${subscriptionId}`;

const STARTED_STATUSES: ReadonlySet<Subscription["status"]> = new Set(["active", "trialing"]);

/**
 * Send the started email unless it has gone out already. Callers call it
 * only from the write that gave the subscription its customer, so a
 * subscription that existed before this email never gets one. Never
 * throws: a failed email must not fail the webhook that created the row.
 */
export async function sendSubscriptionStartedOnce(
	ctx: PluginContext,
	sub: Subscription,
): Promise<void> {
	if (!ctx.email || !sub.customerId || !STARTED_STATUSES.has(sub.status)) return;
	try {
		const key = subscriptionStartedSentKey(sub.id);
		if (await ctx.kv.get(key)) return;
		const customer = await (
			ctx.storage as unknown as {
				customers: { get(id: string): Promise<Customer | null> };
			}
		).customers.get(sub.customerId);
		if (!customer?.email) return;

		const { subject, text, html } = composeSubscriptionStarted({
			customer,
			subscription: sub,
			productTitle: await subscriptionProductTitle(ctx, sub),
			siteName: ctx.site.name,
			manageUrl: await subscriptionManageUrl(ctx, sub),
			text: await loadStorefrontTextOverridesFromKv(ctx.kv),
		});
		await ctx.email.send({ to: customer.email, subject, text, html });
		await ctx.kv.set(key, new Date().toISOString());
	} catch (err) {
		ctx.log.warn("Subscription started email skipped", {
			subscriptionId: sub.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
