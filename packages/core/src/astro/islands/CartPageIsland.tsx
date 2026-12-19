/**
 * Full-page cart. Safe rendering (React escapes text content), quantity
 * controls, line remove, coupon apply/remove, totals summary, and a
 * checkout CTA.
 *
 * Mounts at `client:load` on the storefront's `/cart` page. Reads state
 * from `/cart`, mutates via `PATCH/DELETE /cart/item?lineId={id}`,
 * `POST /cart/coupon`, `DELETE /cart/coupon/remove?code={code}`.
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
	productId: string;
	variantId?: string;
	quantity: number;
	unitPrice: Money;
	lineSubtotal: Money;
	title: string;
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
	vendorShipping?: Array<{ vendorId: string; vendorName: string; amount: Money }>;
}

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

const API = "/_emdash/api/plugins/dashcommerce";

export interface CartPageIslandProps {
	checkoutHref?: string;
	shopHref?: string;
	locale?: string;
	text?: StorefrontTextMap;
}

export default function CartPageIsland({
	checkoutHref = "/checkout",
	shopHref = "/shop",
	locale = "en-US",
	text,
}: CartPageIslandProps) {
	const [cart, setCart] = useState<CartState | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	const reload = useCallback(async () => {
		try {
			const res = await fetch(`${API}/cart`, { credentials: "include" });
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: unknown };
				setError(extractErrorMessage(body, t("cart.loadFailed", text, { status: res.status })));
				return;
			}
			const body = (await res.json()) as { cart: CartState };
			setCart(body.cart);
			setError(null);
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
		}
	}, []);

	useEffect(() => {
		reload();
		const onUpdate = () => {
			reload();
		};
		window.addEventListener("dashcommerce:cart-updated", onUpdate);
		return () => window.removeEventListener("dashcommerce:cart-updated", onUpdate);
	}, [reload]);

	async function updateQuantity(lineId: string, quantity: number) {
		setPending(true);
		setError(null);
		try {
			const res = await fetch(
				`${API}/cart/item?lineId=${encodeURIComponent(lineId)}`,
				{
					method: "PATCH",
					credentials: "include",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ quantity }),
				},
			);
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: unknown };
				setError(extractErrorMessage(body, t("cart.updateFailed", text, { status: res.status })));
				return;
			}
			const body = (await res.json()) as { cart: CartState };
			setCart(body.cart);
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
		} finally {
			setPending(false);
		}
	}

	async function removeLine(lineId: string) {
		setPending(true);
		setError(null);
		try {
			const res = await fetch(
				`${API}/cart/item?lineId=${encodeURIComponent(lineId)}`,
				{ method: "DELETE", credentials: "include" },
			);
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: unknown };
				setError(extractErrorMessage(body, t("cart.removeFailed", text, { status: res.status })));
				return;
			}
			const body = (await res.json()) as { cart: CartState };
			setCart(body.cart);
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
		} finally {
			setPending(false);
		}
	}

	async function clearCart() {
		const ok = window.confirm(t("cart.clearConfirm", text));
		if (!ok) return;
		setPending(true);
		setError(null);
		try {
			const res = await fetch(`${API}/cart/clear`, {
				method: "DELETE",
				credentials: "include",
			});
			const body = (await res.json().catch(() => ({}))) as {
				cart?: CartState;
				error?: unknown;
			};
			if (!res.ok) {
				setError(extractErrorMessage(body, t("cart.clearFailed", text, { status: res.status })));
				return;
			}
			if (body.cart) setCart(body.cart);
		} catch (err) {
			setError(extractErrorMessage(err, t("cart.networkError", text)));
		} finally {
			setPending(false);
		}
	}

	if (!cart && !error) return <p>{t("cart.loading", text)}</p>;
	if (error) {
		return (
			<div role="alert" className="dc-cart-error">
				<p>{error}</p>
				<button type="button" onClick={reload}>
					{t("cart.retry", text)}
				</button>
			</div>
		);
	}
	if (!cart) return null;

	if (cart.items.length === 0) {
		return (
			<div className="dc-cart-empty">
				<h2>{t("cart.emptyHeading", text)}</h2>
				<p>
					<a href={shopHref}>{t("cart.continueShoppingBack", text)}</a>
				</p>
			</div>
		);
	}

	return (
		<div className="dc-cart-page">
			<table className="dc-cart-table">
				<thead>
					<tr>
						<th scope="col" className="dc-th-item">{t("cart.item", text)}</th>
						<th scope="col" className="dc-th-qty">{t("cart.qty", text)}</th>
						<th scope="col" className="dc-th-total">{t("cart.lineTotal", text)}</th>
						<th scope="col"><span className="dc-sr-only">{t("cart.remove", text)}</span></th>
					</tr>
				</thead>
				<tbody>
					{cart.items.map((it) => (
						<tr key={it.lineId}>
							<td>
								<strong>{it.title}</strong>
								<div className="dc-line-unit">
									{formatMoney(it.unitPrice, locale)} {t("cart.each", text)}
								</div>
							</td>
							<td>
								<div className="dc-qty-controls">
									<button
										type="button"
										aria-label={t("cart.decreaseQty", text, { title: it.title })}
										disabled={pending || it.quantity <= 1}
										onClick={() => updateQuantity(it.lineId, it.quantity - 1)}
									>
										−
									</button>
									<input
										type="number"
										min={1}
										value={it.quantity}
										aria-label={t("cart.qtyOf", text, { title: it.title })}
										onChange={(e) => {
											const n = Math.max(1, Number(e.currentTarget.value) || 1);
											updateQuantity(it.lineId, n);
										}}
										disabled={pending}
									/>
									<button
										type="button"
										aria-label={t("cart.increaseQty", text, { title: it.title })}
										disabled={pending}
										onClick={() => updateQuantity(it.lineId, it.quantity + 1)}
									>
										+
									</button>
								</div>
							</td>
							<td className="dc-line-total">
								{formatMoney(it.lineSubtotal, locale)}
							</td>
							<td>
								<button
									type="button"
									className="dc-remove"
									aria-label={t("cart.removeItem", text, { title: it.title })}
									disabled={pending}
									onClick={() => removeLine(it.lineId)}
								>
									×
								</button>
							</td>
						</tr>
					))}
				</tbody>
			</table>

			<CouponBox<CartState>
				coupons={cart.coupons}
				onCart={setCart}
				onPendingChange={setPending}
				disabled={pending}
				locale={locale}
				text={text}
			/>

			<section className="dc-totals">
				<div className="dc-total-row">
					<span>{t("cart.subtotal", text)}</span>
					<span>{formatMoney(cart.subtotal, locale)}</span>
				</div>
				{cart.discountTotal.amount > 0 && (
					<div className="dc-total-row">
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
					return own > 0 ? (
						<div className="dc-total-row">
							<span>{t("cart.shipping", text)}</span>
							<span>{formatMoney({ ...cart.shippingTotal, amount: own }, locale)}</span>
						</div>
					) : null;
				})()}
				{cart.vendorShipping?.map((fee) => (
					<div className="dc-total-row" key={fee.vendorId}>
						<span>
							{t("cart.shipping", text)} · {fee.vendorName}
						</span>
						<span>{fee.amount.amount > 0 ? formatMoney(fee.amount, locale) : "Free"}</span>
					</div>
				))}
				{taxRows(cart.taxLines, cart.taxTotal, Boolean(cart.inclusiveTax), text).map((row, i) => (
					<div className="dc-total-row" key={`${i}-${row.label}`}>
						<span>{row.label}</span>
						<span>{formatMoney(row.amount, locale)}</span>
					</div>
				))}
				<div className="dc-total-row dc-total-row-grand">
					<strong>{t("cart.total", text)}</strong>
					<strong>{formatMoney(cart.total, locale)}</strong>
				</div>
			</section>

			<div className="dc-cart-actions">
				<a href={shopHref}>{t("cart.continueShoppingBack", text)}</a>
				<button
					type="button"
					className="dc-clear-all"
					onClick={clearCart}
					disabled={pending}
				>
					{t("cart.clear", text)}
				</button>
				<a href={checkoutHref} className="dc-btn-primary">
					{t("cart.checkoutArrow", text)}
				</a>
			</div>

			<style>{`
				.dc-cart-page { max-width: 48rem; margin: 0 auto; color: var(--text, #111); }
				.dc-cart-error { padding: 1rem; color: var(--ember, #a00); }
				.dc-cart-empty { padding: 3rem 1rem; text-align: center; color: var(--text-muted, #666); }
				.dc-cart-table { width: 100%; border-collapse: collapse; margin-bottom: 2rem; }
				.dc-cart-table th { text-align: left; padding: 0.75rem 0; border-bottom: 1px solid var(--border-mid, #e4e4e7); color: var(--text-muted, #555); font-weight: 600; font-size: 0.85em; }
				.dc-cart-table td { padding: 0.75rem 0; border-bottom: 1px solid var(--border, #f4f4f5); vertical-align: middle; color: var(--text, #111); }
				.dc-th-qty, .dc-th-total { text-align: right; }
				.dc-line-unit { color: var(--text-muted, #666); font-size: 0.85em; margin-top: 0.25rem; }
				.dc-qty-controls { display: inline-flex; align-items: center; gap: 0.25rem; }
				.dc-qty-controls button {
					width: 1.75rem; height: 1.75rem;
					border: 1px solid var(--border-strong, #d4d4d8);
					background: var(--surface, #fff);
					color: var(--text, #111);
					border-radius: 4px; cursor: pointer; font-size: 1em; line-height: 1;
				}
				.dc-qty-controls button:hover:not(:disabled) { background: var(--surface-2, #f4f4f5); }
				.dc-qty-controls button:disabled { opacity: 0.4; cursor: not-allowed; }
				.dc-qty-controls input {
					width: 3rem; text-align: center; padding: 4px;
					border: 1px solid var(--border-strong, #d4d4d8);
					background: var(--surface, #fff);
					color: var(--text, #111);
					border-radius: 4px;
				}
				.dc-line-total { text-align: right; font-weight: 500; }
				.dc-remove { background: transparent; border: 0; color: var(--text-subtle, #888); cursor: pointer; font-size: 1.25em; padding: 0.25rem 0.5rem; }
				.dc-remove:hover:not(:disabled) { color: var(--ember, #a00); }
				.dc-totals { border-top: 1px solid var(--border-mid, #e4e4e7); padding-top: 1rem; margin-bottom: 2rem; }
				.dc-total-row { display: flex; justify-content: space-between; padding: 0.25rem 0; color: var(--text, #111); }
				.dc-total-row-grand { padding-top: 0.5rem; border-top: 1px solid var(--border-mid, #e4e4e7); margin-top: 0.5rem; font-size: 1.1em; color: var(--text, #111); }
				.dc-cart-actions { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding-top: 1rem; border-top: 1px solid var(--border-mid, #e4e4e7); }
				.dc-clear-all {
					background: transparent; border: 0; cursor: pointer;
					color: var(--text-muted, #666); font-size: 0.9em;
					text-decoration: underline; padding: 0.5rem 0;
				}
				.dc-clear-all:hover:not(:disabled) { color: var(--ember, #a00); }
				.dc-clear-all:disabled { opacity: 0.4; cursor: not-allowed; }
				.dc-btn-primary {
					display: inline-flex; align-items: center;
					padding: 0.75rem 1.5rem;
					background: var(--accent, var(--gold, #111));
					color: var(--accent-on, #fff);
					border-radius: var(--radius, 6px);
					text-decoration: none; font-weight: 500;
				}
				.dc-btn-primary:hover { background: var(--gold-light, var(--accent, #333)); filter: brightness(1.08); text-decoration: none; }
				.dc-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
			`}</style>
		</div>
	);
}
