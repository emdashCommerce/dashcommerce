import { useEffect, useState } from "react";
import { extractErrorMessage } from "../extract-error-message";
import { intervalLabel } from "../interval-label";
import { minorUnitsFactor } from "../minor-units";
import { t, type StorefrontTextMap } from "../storefront-text";

/**
 * Subscription self-service island.
 *
 * Customers arrive here via a signed link (`/subscriptions/<token>`) from
 * their subscription emails or their account page. The token proves
 * ownership; no login is required. An expired link offers to email a
 * fresh one to the address on the subscription.
 *
 * Cancel / Pause / Resume forward to the subscription's provider. For
 * Stripe we also expose a "Manage billing" button that redirects to the
 * Stripe-hosted Billing Portal, where customers can update their card and
 * download invoices. Provider-managed subscriptions (Flutterwave) use the
 * local actions only.
 */

interface Money {
	currency: string;
	amount: number;
}
interface Subscription {
	id: string;
	status: string;
	currency: string;
	unitAmount: Money;
	/** What each period charges, tax and shipping included. */
	renewalAmount?: Money;
	interval: string;
	intervalCount: number;
	currentPeriodEnd: string;
	cancelAtPeriodEnd: boolean;
	providerId?: string;
	/** False when the provider can't resume a cancelled subscription. */
	canResume?: boolean;
}

export interface SubscriptionPortalIslandProps {
	token: string;
	text?: StorefrontTextMap;
}

function formatMoney(m: Money, locale = "en-US") {
	try {
		return new Intl.NumberFormat(locale, {
			style: "currency",
			currency: m.currency,
		}).format(m.amount / minorUnitsFactor(m.currency));
	} catch {
		return `${m.currency} ${m.amount / minorUnitsFactor(m.currency)}`;
	}
}

const API = "/_emdash/api/plugins/dashcommerce";

type LinkProblem = "expired" | "invalid";

/** An expired or bad link, from the code the subscription routes send with a 401. */
export function linkProblem(res: Response, body: { code?: string }): LinkProblem | null {
	if (res.status !== 401) return null;
	return body.code === "link_expired" ? "expired" : "invalid";
}

export default function SubscriptionPortalIsland({ token, text }: SubscriptionPortalIslandProps) {
	const [sub, setSub] = useState<Subscription | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const [link, setLink] = useState<LinkProblem | null>(null);
	const [newLink, setNewLink] = useState<"idle" | "sending" | "sent">("idle");
	const [newLinkError, setNewLinkError] = useState<string | null>(null);

	async function reload() {
		try {
			const res = await fetch(`${API}/subscriptions/state?token=${encodeURIComponent(token)}`, {
				credentials: "include",
			});
			const body = (await res.json()) as {
				subscription?: Subscription;
				error?: unknown;
				code?: string;
			};
			const problem = linkProblem(res, body);
			if (problem) return setLink(problem);
			if (!res.ok) {
				setError(extractErrorMessage(body, t("sub.invalidLink", text)));
				return;
			}
			setSub(body.subscription ?? null);
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
		}
	}

	useEffect(() => {
		reload();
	}, []);

	const providerManaged = Boolean(sub?.providerId && sub.providerId !== "stripe");

	async function act(action: "cancel" | "pause" | "resume") {
		setPending(true);
		setError(null);
		try {
			const res = await fetch(`${API}/subscriptions/${action}`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					token,
					...(action === "cancel" ? { mode: providerManaged ? "immediate" : "at_period_end" } : {}),
				}),
			});
			const body = (await res.json()) as { error?: unknown; code?: string };
			const problem = linkProblem(res, body);
			if (problem) {
				setLink(problem);
			} else if (!res.ok) {
				setError(extractErrorMessage(body, t("sub.actionFailed", text)));
			} else {
				await reload();
			}
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
		} finally {
			setPending(false);
		}
	}

	async function openPortal() {
		setPending(true);
		setError(null);
		try {
			const res = await fetch(`${API}/subscriptions/portal`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ token, returnUrl: window.location.href }),
			});
			const body = (await res.json()) as { url?: string; error?: unknown; code?: string };
			const problem = linkProblem(res, body);
			if (problem) {
				setLink(problem);
				setPending(false);
				return;
			}
			if (!res.ok || !body.url) {
				setError(extractErrorMessage(body, t("sub.portalFailed", text)));
				setPending(false);
				return;
			}
			window.location.href = body.url;
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
			setPending(false);
		}
	}

	async function requestNewLink() {
		setNewLink("sending");
		setNewLinkError(null);
		try {
			const res = await fetch(`${API}/subscriptions/new-link`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ token }),
			});
			if (res.ok) return setNewLink("sent");
			if (res.status === 401) return setLink("invalid");
			setNewLinkError(t("sub.actionFailed", text));
		} catch {
			setNewLinkError(t("cart.networkError", text));
		}
		setNewLink("idle");
	}

	if (link === "invalid") return <p role="alert">{t("sub.invalidLink", text)}</p>;
	if (link === "expired") {
		return (
			<section className="dc-sub-portal">
				<p>{t("sub.linkExpired", text)}</p>
				{newLink === "sent" ? (
					<p aria-live="polite">{t("sub.newLinkSent", text)}</p>
				) : (
					<div className="dc-actions">
						<button type="button" onClick={requestNewLink} disabled={newLink === "sending"}>
							{newLink === "sending" ? t("sub.sendingNewLink", text) : t("sub.sendNewLink", text)}
						</button>
					</div>
				)}
				{newLinkError && <p role="alert">{newLinkError}</p>}
			</section>
		);
	}
	if (error) return <p role="alert">{error}</p>;
	if (!sub) return <p>{t("sub.loading", text)}</p>;

	return (
		<section className="dc-sub-portal">
			<h2>{t("sub.title", text)}</h2>
			<p>
				<strong>{t("sub.status", text)}</strong> {sub.status}
			</p>
			<p>
				<strong>{t("sub.price", text)}</strong> {formatMoney(sub.renewalAmount ?? sub.unitAmount)}{" "}
				{t("sub.every", text, { interval: intervalLabel(sub.interval, sub.intervalCount) })}
			</p>
			<p>
				<strong>{t("sub.nextBilled", text)}</strong> {new Date(sub.currentPeriodEnd).toLocaleDateString()}
			</p>
			{sub.cancelAtPeriodEnd && (
				<p className="dc-notice">{t("sub.cancelScheduled", text)}</p>
			)}
			<div className="dc-actions">
				{!sub.cancelAtPeriodEnd && sub.status !== "canceled" && (
					<button type="button" onClick={() => act("cancel")} disabled={pending}>
						{providerManaged ? t("sub.cancel", text) : t("sub.cancelAtEnd", text)}
					</button>
				)}
				{!providerManaged && sub.status !== "canceled" && sub.status !== "paused" && (
					<button type="button" onClick={() => act("pause")} disabled={pending}>
						{t("sub.pause", text)}
					</button>
				)}
				{sub.canResume !== false &&
					(sub.status === "paused" || (providerManaged && sub.status === "canceled")) && (
						<button type="button" onClick={() => act("resume")} disabled={pending}>
							{t("sub.resume", text)}
						</button>
					)}
				{!providerManaged && (
					<button
						type="button"
						onClick={openPortal}
						disabled={pending}
						className="dc-actions-secondary"
					>
						{t("sub.manageBilling", text)}
					</button>
				)}
			</div>
		</section>
	);
}
