/**
 * Dispute alert — tells the store's admins that a customer disputed a
 * payment. Sent once, when core first sees the dispute, whatever its status
 * (see `orders/dispute.ts`). Some
 * providers settle an unanswered dispute against the merchant within hours
 * (Paystack: 16), so the deadline leads.
 */

import type { PluginContext } from "emdash";
import type { Order, OrderDispute } from "../types";
import { formatMoney } from "./format";
import { escapeHtml, renderHtml } from "./layout";
import { shopTimeZone } from "./shop-time-zone";
import type { ComposedEmail } from "./receipt";

/** EmDash's admin role. */
const ROLE_ADMIN = 50;

/**
 * A disputed subscription renewal. Renewals are subscription invoices, not
 * orders, so the alert names the payment and the customer instead.
 */
export interface DisputedRenewal {
	kind: "renewal";
	paymentReference: string;
	subscriptionId: string;
	customerEmail?: string;
}

/** What was disputed: an order's payment, or a subscription renewal. */
export type DisputedPayment = Order | DisputedRenewal;

function isRenewal(payment: DisputedPayment): payment is DisputedRenewal {
	return (payment as DisputedRenewal).kind === "renewal";
}

export interface ComposeDisputeAlertInput {
	/** An order, or a subscription renewal (see {@link DisputedRenewal}). */
	order: DisputedPayment;
	dispute: OrderDispute;
	providerLabel: string;
	siteName: string;
	/** When the email is written; tests pass a fixed time. */
	now?: Date;
	/** The shop's IANA time zone; the deadline is shown in UTC without one. */
	timeZone?: string;
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * The deadline in the shop's time zone (UTC without one), plus the time left
 * when the email was written, which is what the admin acts on. The deadline
 * is the one the provider sends: how long a merchant has differs by provider
 * and country.
 */
export function formatDeadline(iso: string, now: Date = new Date(), timeZone?: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	const when = formatInZone(date, timeZone);
	const left = date.getTime() - now.getTime();
	if (left <= 0) return `${when} (already passed)`;
	const hours = Math.round(left / HOUR_MS);
	const remaining =
		hours < 1
			? "in under an hour"
			: hours < 48
				? `in about ${hours} hour${hours === 1 ? "" : "s"}`
				: `in about ${Math.round(hours / 24)} days`;
	return `${when} (${remaining})`;
}

/** "Mon 7 Dec 2026, 08:57 Nairobi time", or "… 05:57 UTC". */
function formatInZone(date: Date, timeZone: string | undefined): string {
	const zone = timeZone ?? "UTC";
	let parts: Intl.DateTimeFormatPart[];
	try {
		parts = new Intl.DateTimeFormat("en-GB", {
			timeZone: zone,
			weekday: "short",
			day: "numeric",
			month: "short",
			year: "numeric",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		}).formatToParts(date);
	} catch {
		return formatInZone(date, undefined);
	}
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((p) => p.type === type)?.value ?? "";
	const label =
		zone === "UTC" ? "UTC" : `${(zone.split("/").pop() ?? zone).replace(/_/g, " ")} time`;
	return `${part("weekday")} ${part("day")} ${part("month")} ${part("year")}, ${part("hour")}:${part("minute")} ${label}`;
}

/**
 * Sent when core first sees a dispute. Usually it is open and the admin must
 * answer it; a dispute first seen already settled gets wording for its
 * outcome instead.
 */
export function composeDisputeAlert(input: ComposeDisputeAlertInput): ComposedEmail {
	const { order: payment, dispute, providerLabel, siteName, now, timeZone } = input;
	const renewal = isRenewal(payment) ? payment : undefined;
	const order = isRenewal(payment) ? undefined : payment;
	const amount = formatMoney(dispute.amount);
	const deadline = dispute.dueAt ? formatDeadline(dispute.dueAt, now, timeZone) : null;
	const what = order ? `order ${order.orderNumber}` : "a subscription renewal";
	const short = order ? order.orderNumber : "a subscription renewal";

	const heading =
		dispute.status === "won"
			? "Dispute settled in your favour"
			: dispute.status === "lost"
				? "Dispute settled for the customer"
				: "Payment disputed";
	const subject =
		dispute.status === "won"
			? `Dispute won on ${what}`
			: dispute.status === "lost"
				? `Dispute lost on ${what}`
				: `Payment disputed on ${what}`;

	const opening = `A customer disputed ${amount} on ${what}.`;
	const outcome: string[] =
		dispute.status === "won"
			? [
					`${providerLabel} has already settled it in your favour, so you keep the money. Nothing to do.`,
				]
			: dispute.status === "lost"
				? [
						`${providerLabel} has already settled it for the customer, so the money goes back to them.`,
						order
							? "DashCommerce has counted it as a refund on the order."
							: "It is not counted against any order.",
					]
				: [
						`Answer it in your ${providerLabel} dashboard (dispute ${dispute.providerDisputeId}). If it is not answered in time, the customer usually gets the money back.`,
						order ? "Don't ship this order until the dispute is resolved." : "",
					];
	const details = [
		dispute.status === "open" && deadline ? `Answer by: ${deadline}` : "",
		dispute.reason ? `Reason given: ${dispute.reason}` : "",
		renewal ? `Payment reference: ${renewal.paymentReference}` : "",
		renewal?.customerEmail ? `Customer: ${renewal.customerEmail}` : "",
		dispute.status === "open" ? "" : `${providerLabel} dispute: ${dispute.providerDisputeId}`,
	];

	const shownDetails = details.filter((line) => line !== "");
	const shownOutcome = outcome.filter((line) => line !== "");
	const text = [opening, ...shownDetails, "", ...shownOutcome, "", `— ${siteName}`].join("\n");

	const disputedOn = order
		? `order <strong>${escapeHtml(order.orderNumber)}</strong>`
		: "a subscription renewal";
	const body = `
	<h1>${escapeHtml(heading)}</h1>
	<p>A customer disputed <strong>${escapeHtml(amount)}</strong> on ${disputedOn}.</p>
	${shownDetails.map((line) => `<p class="muted">${escapeHtml(line)}</p>`).join("")}
	${shownOutcome.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}`;

	return {
		subject,
		text,
		html: renderHtml({
			siteName,
			preheader: `${amount} disputed on ${short}`,
			body,
		}),
	};
}

/**
 * Email every admin user. Never throws: the dispute is recorded either way,
 * and the admin order page shows it. Returns "failed" when sending failed,
 * so the caller can try again later; "skipped" when there is no email
 * provider or admin to send to, which a retry wouldn't change.
 */
export async function sendDisputeAlert(
	ctx: PluginContext,
	order: DisputedPayment,
	dispute: OrderDispute,
	providerLabel: string,
): Promise<"sent" | "skipped" | "failed"> {
	const where = isRenewal(order)
		? { subscriptionId: order.subscriptionId, paymentReference: order.paymentReference }
		: { orderId: order.id };
	if (!ctx.email) {
		ctx.log.warn("No email provider configured; dispute alert not sent", {
			...where,
			providerDisputeId: dispute.providerDisputeId,
		});
		return "skipped";
	}
	try {
		const admins = ctx.users ? (await ctx.users.list({ role: ROLE_ADMIN, limit: 50 })).items : [];
		const recipients = [...new Set(admins.map((u) => u.email).filter(Boolean))];
		if (recipients.length === 0) {
			ctx.log.warn("No admin user to send the dispute alert to", {
				...where,
				providerDisputeId: dispute.providerDisputeId,
			});
			return "skipped";
		}
		const { subject, text, html } = composeDisputeAlert({
			order,
			dispute,
			providerLabel,
			siteName: ctx.site.name,
			timeZone: await shopTimeZone(ctx),
		});
		for (const to of recipients) {
			await ctx.email.send({ to, subject, text, html });
		}
		return "sent";
	} catch (err) {
		ctx.log.warn("Failed to send dispute alert; will try again on the provider's retry", {
			...where,
			providerDisputeId: dispute.providerDisputeId,
			error: err instanceof Error ? err.message : String(err),
		});
		return "failed";
	}
}
