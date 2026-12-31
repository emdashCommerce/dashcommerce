import { useEffect, useRef, useState } from "react";
import { nameWithOptions } from "../item-options";
import { minorUnitsFactor } from "../minor-units";
import { orderTotalRows } from "../order-total-rows";
import { t, type StorefrontTextMap } from "../storefront-text";

interface Money {
	currency: string;
	amount: number;
}
interface Item {
	id: string;
	name: string;
	attributes?: Record<string, string>;
	quantity: number;
	total: Money;
}
interface Order {
	id: string;
	orderNumber: string;
	status: string;
	customerEmail: string;
	subtotal: Money;
	discountTotal: Money;
	shippingTotal: Money;
	taxTotal: Money;
	taxLines?: { label: string; amount: Money; rate?: number }[];
	inclusiveTax?: { rate: number; label?: string };
	total: Money;
	currency: string;
	/** A free trial started with a card check (routes/orders-public.ts). */
	freeTrial?: {
		cardCheck: Money;
		refunded: boolean;
		trialEndsAt: string;
		started: boolean;
		message?: string;
	};
	pickup?: { location?: string; instructions?: string; hours?: string };
	dueOnDelivery?: boolean;
	shippingMethodLabel?: string;
}
type PollResponse =
	| { status: "ready"; order: Order; items: Item[] }
	| { status: "pending" }
	| { status: "failed" };

export interface OrderSummaryIslandProps {
	orderDraftId: string;
	pollIntervalMs?: number;
	maxDurationMs?: number;
	text?: StorefrontTextMap;
}

export function formatMoney(m: Money, locale = "en-US") {
	try {
		return new Intl.NumberFormat(locale, {
			style: "currency",
			currency: m.currency,
		}).format(m.amount / minorUnitsFactor(m.currency));
	} catch {
		return `${m.currency} ${m.amount / minorUnitsFactor(m.currency)}`;
	}
}

export function OrderLines({ items }: { items: Item[] }) {
	return (
		<ul>
			{items.map((it) => (
				<li key={it.id}>
					{it.quantity} × {nameWithOptions(it)} — {formatMoney(it.total)}
				</li>
			))}
		</ul>
	);
}

export default function OrderSummaryIsland({
	orderDraftId,
	pollIntervalMs = 800,
	maxDurationMs = 60_000,
	text,
}: OrderSummaryIslandProps) {
	const [result, setResult] = useState<PollResponse | null>(null);
	const [timedOut, setTimedOut] = useState(false);
	const timerRef = useRef<number | null>(null);
	const notifiedRef = useRef(false);

	useEffect(() => {
		const deadline = Date.now() + maxDurationMs;
		let ready = false;
		async function poll() {
			// A trial order can be ready before its subscription has started
			// (the thank-you page may beat the provider's webhook): keep
			// polling, more slowly, until it starts or the window closes.
			if (ready && Date.now() > deadline) return;
			if (Date.now() > deadline) {
				setTimedOut(true);
				// Give any lingering cart UI a chance to drop stale items
				// even if order polling timed out — the webhook may have
				// arrived after our window closed.
				if (!notifiedRef.current) {
					notifiedRef.current = true;
					window.dispatchEvent(
						new CustomEvent("dashcommerce:cart-updated", {
							detail: { silent: true },
						}),
					);
				}
				return;
			}
			try {
				const res = await fetch(
					`/_emdash/api/plugins/dashcommerce/orders/by-draft?id=${encodeURIComponent(orderDraftId)}`,
					{ credentials: "include" },
				);
				const body = (await res.json()) as PollResponse;
				if (body.status === "ready" || body.status === "failed") {
					setResult(body);
					const trial = body.status === "ready" ? body.order.freeTrial : undefined;
					if (trial && !trial.started && !trial.message) {
						ready = true;
						timerRef.current = window.setTimeout(poll, Math.max(pollIntervalMs, 3000));
					}
					// Order persisted → webhook fired → server-side cart
					// has been cleared. Broadcast so CartDrawerIsland /
					// CartPageIsland refetch and render an empty cart.
					if (!notifiedRef.current) {
						notifiedRef.current = true;
						window.dispatchEvent(
							new CustomEvent("dashcommerce:cart-updated", {
								detail: { silent: true },
							}),
						);
					}
					return;
				}
				setResult(body);
				timerRef.current = window.setTimeout(poll, pollIntervalMs);
			} catch {
				timerRef.current = window.setTimeout(poll, pollIntervalMs);
			}
		}
		poll();
		return () => {
			if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		};
	}, [orderDraftId, pollIntervalMs, maxDurationMs]);

	if (timedOut) {
		return (
			<div role="alert">
				<h2>{t("order.processingTitle", text)}</h2>
				<p>
					{t("order.processingBody", text, { id: orderDraftId })}
				</p>
			</div>
		);
	}

	if (!result || result.status === "pending") {
		return (
			<div>
				<h2>{t("order.confirming", text)}</h2>
				<p>{t("order.holdOn", text)}</p>
			</div>
		);
	}

	if (result.status === "failed") {
		return (
			<div role="alert">
				<h2>{t("order.failedTitle", text)}</h2>
				<p>
					{t("order.failedBody", text, { id: orderDraftId })}
				</p>
			</div>
		);
	}

	const { order, items } = result;
	return (
		<section className="dc-order-summary">
			<h2>{t("order.thanks", text, { orderNumber: order.orderNumber })}</h2>
			<p>
				{t("order.receiptSent", text, { email: order.customerEmail })}
			</p>
			<OrderLines items={items} />
			<OrderTotals order={order} text={text} />
			<p className="dc-total">
				<strong>{t("cart.total", text)}:</strong> {formatMoney(order.total)}
			</p>
			{order.dueOnDelivery && (
				<p>{t("checkout.dueOnDelivery", text, { total: formatMoney(order.total) })}</p>
			)}
			{order.freeTrial && <FreeTrialNote trial={order.freeTrial} text={text} />}
			{order.pickup && (
				<div className="dc-pickup">
					<h3>
						{t("checkout.pickup", text)}
						{order.shippingMethodLabel ? ` · ${order.shippingMethodLabel}` : ""}
					</h3>
					{order.pickup.location && (
						<p>
							<strong>{t("checkout.pickupFrom", text)}:</strong> {order.pickup.location}
						</p>
					)}
					{order.pickup.hours && (
						<p>
							<strong>{t("checkout.pickupHours", text)}:</strong> {order.pickup.hours}
						</p>
					)}
					{order.pickup.instructions && (
						<p>
							<strong>{t("checkout.pickupDirections", text)}:</strong> {order.pickup.instructions}
						</p>
					)}
					<p>{t("order.pickupBring", text)}</p>
				</div>
			)}
			<style>{`
        .dc-order-summary {
          max-width: 32rem;
          margin: 2rem auto;
          padding: 2rem;
          background: var(--success-bg, rgba(76, 175, 120, 0.08));
          border: 1px solid var(--success, #b8d9bf);
          border-radius: var(--radius-lg, 8px);
          color: var(--text, #111);
        }
        .dc-order-summary ul {
          list-style: none;
          padding: 0;
        }
        .dc-order-summary li {
          padding: 0.5rem 0;
          border-bottom: 1px solid var(--border-mid, rgba(76, 175, 120, 0.25));
          color: var(--text, #111);
        }
        .dc-order-summary .dc-row {
          display: flex;
          justify-content: space-between;
          gap: 1rem;
          margin: 0.25rem 0;
          overflow-wrap: anywhere;
        }
        .dc-trial {
          display: block;
          margin-top: 1rem;
          line-height: 1.5;
          color: var(--text, #111);
        }
        .dc-total {
          font-size: 1.2em;
          margin-top: 1rem;
          color: var(--text, #111);
        }
        .dc-pickup {
          margin-top: 1rem;
          white-space: pre-line;
          overflow-wrap: anywhere;
        }
        .dc-pickup h3 {
          margin: 0 0 0.5rem;
          font-size: 1em;
        }
        .dc-pickup p {
          margin: 0.25rem 0;
        }
      `}</style>
		</section>
	);
}

/** The receipt's rows above the total: subtotal, discount, shipping, tax. */
export function OrderTotals({ order, text }: { order: Order; text?: StorefrontTextMap }) {
	return (
		<div>
			{orderTotalRows(order, text).map((row, i) => (
				<p className="dc-row" key={`${i}-${row.label}`}>
					<span>{row.label}</span>
					<span>
						{row.deducted ? "−" : ""}
						{formatMoney(row.amount)}
					</span>
				</p>
			))}
		</div>
	);
}

function FreeTrialNote({
	trial,
	text,
}: {
	trial: NonNullable<Order["freeTrial"]>;
	text?: StorefrontTextMap;
}) {
	if (trial.message) {
		return <output className="dc-trial">{trial.message}</output>;
	}
	const ends = new Date(trial.trialEndsAt).toLocaleDateString(undefined, {
		day: "numeric",
		month: "long",
		year: "numeric",
	});
	const check = formatMoney(trial.cardCheck);
	return (
		<output className="dc-trial">
			{trial.started
				? t("order.trialRunsUntil", text, { date: ends })
				: t("order.trialSettingUp", text)}{" "}
			{trial.refunded
				? t("order.trialCheckRefunded", text, { amount: check })
				: t("order.trialCheckWillRefund", text, { amount: check })}
		</output>
	);
}
