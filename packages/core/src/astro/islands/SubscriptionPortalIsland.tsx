import { useEffect, useState } from "react";
import { extractErrorMessage } from "../extract-error-message";
import { intervalLabel } from "../interval-label";
import { t, type StorefrontTextMap } from "../storefront-text";

/**
 * Subscription self-service island.
 *
 * Customers arrive here via a signed token link emailed with their
 * subscription receipt (`/account/subscription?token=…`). The token
 * proves ownership; no login is required (DashCommerce uses
 * email-gated accounts).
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
		}).format(m.amount / 100);
	} catch {
		return `${m.currency} ${m.amount / 100}`;
	}
}

const API = "/_emdash/api/plugins/dashcommerce";

export default function SubscriptionPortalIsland({ token, text }: SubscriptionPortalIslandProps) {
	const [sub, setSub] = useState<Subscription | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	async function reload() {
		try {
			const res = await fetch(`${API}/subscriptions/state?token=${encodeURIComponent(token)}`, {
				credentials: "include",
			});
			const body = (await res.json()) as {
				subscription?: Subscription;
				error?: unknown;
			};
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
			const body = (await res.json()) as { error?: unknown };
			if (!res.ok) {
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
			const body = (await res.json()) as { url?: string; error?: unknown };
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
