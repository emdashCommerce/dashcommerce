/**
 * Order summary sidebar for the checkout page. Polls the cart + the
 * available shipping methods (once an address is on the cart), lets
 * the user pick a method and apply a coupon, and renders running totals.
 *
 * With `shippingPicker={false}` the summary leaves choosing to the
 * checkout form's own shipping step and shows the chosen option in the
 * totals instead, so the options aren't listed twice.
 *
 * Listens for `dashcommerce:cart-updated` and refetches on every
 * update so the totals stay in sync with payment-form state changes
 * the host page may trigger.
 */

import { useCallback, useEffect, useState } from "react";
import { extractErrorMessage } from "../extract-error-message";
import { minorUnitsFactor } from "../minor-units";
import { t, type StorefrontTextMap } from "../storefront-text";
import { type TaxLineLike, taxRows } from "../tax-rows";
import CouponBox, { type AppliedCoupon } from "./CouponBox";

interface Money {
	currency: string;
	amount: number;
}
interface CartLine {
	lineId: string;
	title: string;
	quantity: number;
	unitPrice: Money;
	lineSubtotal: Money;
}
interface ShippingRateOption {
	methodId: string;
	label: string;
	amount: Money;
}
interface CartState {
	items: CartLine[];
	coupons: AppliedCoupon[];
	subtotal: Money;
	discountTotal: Money;
	shippingTotal: Money;
	taxTotal: Money;
	taxLines?: TaxLineLike[];
	inclusiveTax?: { rate: number; label?: string };
	total: Money;
	currency: string;
	shippingAddress?: unknown;
	shippingMethod?: { id: string; label: string; amount: Money; pickup?: PickupDetails };
	vendorShipping?: Array<{ vendorId: string; vendorName: string; amount: Money }>;
}
interface PickupDetails {
	location?: string;
	instructions?: string;
	hours?: string;
}

const API = "/_emdash/api/plugins/dashcommerce";

export function formatMoney(m: Money | null | undefined, locale = "en-US") {
	if (!m) return "—";
	try {
		return new Intl.NumberFormat(locale, {
			style: "currency",
			currency: m.currency,
		}).format(m.amount / minorUnitsFactor(m.currency));
	} catch {
		return `${m.currency} ${m.amount / minorUnitsFactor(m.currency)}`;
	}
}

/** Whether the summary lists shipping options to choose from. */
export function showsShippingOptions(
	shippingPicker: boolean,
	hasAddress: boolean,
	optionCount: number,
): boolean {
	return shippingPicker && hasAddress && optionCount > 0;
}

/**
 * The summary's shipping row. With the picker off it names the chosen
 * option, and a zero-priced one reads "Free"; otherwise it's a plain
 * "Shipping" row, shown only when shipping costs something.
 */
export function shippingTotalRow(
	shippingPicker: boolean,
	method: { label: string } | undefined,
	total: Money,
	format: (m: Money) => string,
	text?: StorefrontTextMap,
): { label: string; value: string } | null {
	if (!shippingPicker && method) {
		return {
			label: t("cart.shippingNamed", text, { label: method.label }),
			value: total.amount > 0 ? format(total) : t("cart.shippingFree", text),
		};
	}
	return total.amount > 0
		? { label: t("cart.shipping", text), value: format(total) }
		: null;
}

export interface CheckoutSidebarIslandProps {
	locale?: string;
	/**
	 * List the shipping options to choose from (default). Turn off when the
	 * checkout form has its own shipping step, such as `HostedCheckoutForm`.
	 */
	shippingPicker?: boolean;
	/**
	 * Show the coupon box (default). Turn off when the payment is set up
	 * before the customer presses Pay, as with Stripe Elements: a code
	 * applied after that would show in the summary but not be charged.
	 * Hosted and on-page checkouts (HostedCheckoutForm) fix the amount on
	 * Pay, so they keep the box.
	 */
	couponEntry?: boolean;
	text?: StorefrontTextMap;
}

export default function CheckoutSidebarIsland({
	locale = "en-US",
	shippingPicker = true,
	couponEntry = true,
	text,
}: CheckoutSidebarIslandProps) {
	const [cart, setCart] = useState<CartState | null>(null);
	const [methods, setMethods] = useState<ShippingRateOption[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	const reload = useCallback(async () => {
		try {
			const res = await fetch(`${API}/cart`, { credentials: "include" });
			if (!res.ok) {
				const fail = (await res.json().catch(() => ({}))) as { error?: unknown };
				setError(extractErrorMessage(fail, t("cart.loadFailed", text, { status: res.status })));
				return;
			}
			const body = (await res.json()) as { cart: CartState };
			setCart(body.cart);
			setError(null);
			if (shippingPicker && body.cart.shippingAddress) {
				const mRes = await fetch(`${API}/cart/shipping-methods`, {
					credentials: "include",
				});
				if (mRes.ok) {
					const mBody = (await mRes.json()) as { options: ShippingRateOption[] };
					setMethods(mBody.options ?? []);
				}
			}
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
		}
	}, [shippingPicker]);

	useEffect(() => {
		reload();
		const onUpdate = () => reload();
		window.addEventListener("dashcommerce:cart-updated", onUpdate);
		return () => window.removeEventListener("dashcommerce:cart-updated", onUpdate);
	}, [reload]);

	async function pickMethod(methodId: string) {
		setPending(true);
		setError(null);
		try {
			const res = await fetch(`${API}/cart/shipping-method`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ methodId }),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: unknown };
				setError(extractErrorMessage(body, t("checkout.saveMethodFailed", text)));
				return;
			}
			const body = (await res.json()) as { cart: CartState };
			setCart(body.cart);
			window.dispatchEvent(
				new CustomEvent("dashcommerce:cart-updated", { detail: { silent: true } }),
			);
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
		} finally {
			setPending(false);
		}
	}

	if (!cart) {
		return (
			<aside
				className="dc-checkout-sidebar"
				aria-label={t("checkout.orderSummary", text)}
				style={{
					color: "var(--text-muted, #666)",
					fontSize: "0.9em",
				}}
			>
				{t("checkout.loadingSummary", text)}
			</aside>
		);
	}

	return (
		<aside className="dc-checkout-sidebar" aria-label={t("checkout.orderSummary", text)}>
			<h3>{t("checkout.orderSummary", text)}</h3>
			{error && <p role="alert" className="dc-sidebar-error">{error}</p>}
			<ul className="dc-sidebar-items">
				{cart.items.map((it) => (
					<li key={it.lineId}>
						<span className="dc-sidebar-qty">{it.quantity}×</span>{" "}
						<span className="dc-sidebar-title">{it.title}</span>
						<span className="dc-sidebar-total">
							{formatMoney(it.lineSubtotal, locale)}
						</span>
					</li>
				))}
			</ul>

			{showsShippingOptions(shippingPicker, Boolean(cart.shippingAddress), methods.length) && (
				<section className="dc-sidebar-shipping">
					<h4>{t("cart.shipping", text)}</h4>
					<ul>
						{methods.map((m) => (
							<li key={m.methodId}>
								<label>
									<input
										type="radio"
										name="shipping-method"
										checked={cart.shippingMethod?.id === m.methodId}
										onChange={() => pickMethod(m.methodId)}
										disabled={pending}
									/>{" "}
									<span>{m.label}</span>
									<span className="dc-sidebar-method-amt">
										{formatMoney(m.amount, locale)}
									</span>
								</label>
							</li>
						))}
					</ul>
				</section>
			)}

			{couponEntry && (
				<CouponBox<CartState>
					coupons={cart.coupons}
					onCart={setCart}
					onPendingChange={setPending}
					disabled={pending}
					headingLevel={4}
					locale={locale}
					text={text}
				/>
			)}

			{cart.shippingMethod?.pickup && (
				<section className="dc-sidebar-pickup" aria-label={t("checkout.pickupTitle", text)}>
					<h4>{t("checkout.pickup", text)}</h4>
					{cart.shippingMethod.pickup.location && (
						<p>
							<strong>{t("checkout.pickupFrom", text)}:</strong> {cart.shippingMethod.pickup.location}
						</p>
					)}
					{cart.shippingMethod.pickup.hours && (
						<p>
							<strong>{t("checkout.pickupHours", text)}:</strong> {cart.shippingMethod.pickup.hours}
						</p>
					)}
					{cart.shippingMethod.pickup.instructions && (
						<p>
							<strong>{t("checkout.pickupDirections", text)}:</strong> {cart.shippingMethod.pickup.instructions}
						</p>
					)}
				</section>
			)}

			<section className="dc-sidebar-totals">
				<div className="dc-row">
					<span>{t("cart.subtotal", text)}</span>
					<span>{formatMoney(cart.subtotal, locale)}</span>
				</div>
				{cart.discountTotal.amount > 0 && (
					<div className="dc-row">
						<span>{t("cart.discount", text)}</span>
						<span>−{formatMoney(cart.discountTotal, locale)}</span>
					</div>
				)}
				{(() => {
					// The store's own shipping; each vendor's fee has its own row below.
					const own = (cart.vendorShipping ?? []).reduce(
						(left, fee) => left - fee.amount.amount,
						cart.shippingTotal.amount,
					);
					const row = shippingTotalRow(
						shippingPicker,
						cart.shippingMethod,
						{ ...cart.shippingTotal, amount: own },
						(m) => formatMoney(m, locale),
						text,
					);
					return row ? (
						<div className="dc-row">
							<span>{row.label}</span>
							<span>{row.value}</span>
						</div>
					) : null;
				})()}
				{cart.vendorShipping?.map((fee) => (
					<div className="dc-row" key={fee.vendorId}>
						<span>Shipping · {fee.vendorName}</span>
						<span>{fee.amount.amount > 0 ? formatMoney(fee.amount, locale) : "Free"}</span>
					</div>
				))}
				{taxRows(cart.taxLines, cart.taxTotal, Boolean(cart.inclusiveTax), text).map((row, i) => (
					<div className="dc-row" key={`${i}-${row.label}`}>
						<span>{row.label}</span>
						<span>{formatMoney(row.amount, locale)}</span>
					</div>
				))}
				<div className="dc-row dc-row-grand">
					<strong>{t("cart.total", text)}</strong>
					<strong>{formatMoney(cart.total, locale)}</strong>
				</div>
			</section>

			<style>{`
				.dc-checkout-sidebar {
					padding: 1.25rem;
					border: 1px solid var(--border-mid, #e4e4e7);
					border-radius: var(--radius-lg, 8px);
					background: var(--bg-2, #fafafa);
					color: var(--text, #111);
					position: sticky;
					top: 1rem;
				}
				.dc-checkout-sidebar h3 { margin: 0 0 0.75rem; font-size: 1em; color: var(--text, #111); }
				.dc-checkout-sidebar h4 { margin: 0.75rem 0 0.5rem; font-size: 0.9em; color: var(--text, #111); }
				.dc-sidebar-error { color: var(--ember, #a00); font-size: 0.9em; margin: 0 0 0.5rem; }
				.dc-sidebar-items { list-style: none; padding: 0; margin: 0 0 1rem; font-size: 0.9em; }
				.dc-sidebar-items li { display: grid; grid-template-columns: auto 1fr auto; gap: 0.5rem; padding: 0.25rem 0; color: var(--text, #111); }
				.dc-sidebar-qty { color: var(--text-muted, #666); }
				.dc-sidebar-title { color: var(--text, #111); }
				.dc-sidebar-total { color: var(--text, #111); font-variant-numeric: tabular-nums; }
				.dc-sidebar-shipping ul { list-style: none; padding: 0; margin: 0; font-size: 0.9em; }
				.dc-sidebar-shipping li { padding: 0.25rem 0; }
				.dc-sidebar-shipping label { display: grid; grid-template-columns: auto 1fr auto; gap: 0.5rem; align-items: center; cursor: pointer; color: var(--text, #111); }
				.dc-sidebar-method-amt { font-variant-numeric: tabular-nums; color: var(--text-mid, #444); }
				.dc-checkout-sidebar .dc-coupon { padding: 0.75rem 0 0; margin-bottom: 0; }
				.dc-sidebar-pickup { margin-top: 0.75rem; font-size: 0.9em; color: var(--text, #111); white-space: pre-line; overflow-wrap: anywhere; }
				.dc-sidebar-pickup p { margin: 0.25rem 0; }
				.dc-sidebar-totals { margin-top: 1rem; padding-top: 0.75rem; border-top: 1px solid var(--border-mid, #e4e4e7); }
				.dc-row { display: flex; justify-content: space-between; padding: 0.25rem 0; font-size: 0.9em; color: var(--text, #111); }
				.dc-row-grand { padding-top: 0.5rem; margin-top: 0.5rem; border-top: 1px solid var(--border-mid, #e4e4e7); font-size: 1em; color: var(--text, #111); }
			`}</style>
		</aside>
	);
}
