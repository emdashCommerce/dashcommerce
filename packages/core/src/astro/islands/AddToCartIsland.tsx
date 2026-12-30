import { useEffect, useMemo, useState } from "react";
import { extractErrorMessage } from "../extract-error-message";
import { minorUnitsFactor } from "../minor-units";
import { t, type StorefrontTextMap } from "../storefront-text";

export interface VariantOption {
	id: string;
	sku: string;
	attributes: Record<string, string>;
	stockQuantity: number | null;
	priceMinor: number | null;
	compareAtMinor?: number | null;
	currency: string;
	imageMediaId?: string;
	imageUrl?: string;
}

export interface AddToCartIslandProps {
	productId: string;
	variantId?: string;
	variants?: VariantOption[];
	attributeKeys?: string[];
	label?: string;
	disabled?: boolean;
	text?: StorefrontTextMap;
	/** Fetch `/products/variants` when the host page did not pass variants. */
	fetchVariants?: boolean;
	/** Product-level price shown until a variant is chosen. */
	basePriceMinor?: number | null;
	compareAtMinor?: number | null;
	currency?: string;
	locale?: string;
	/** Show the selected variant's price/stock/image above the button. */
	showSelection?: boolean;
}

interface CurrencyMismatch {
	code: "currency_not_priced";
	cartCurrency: string;
	switchableCurrencies: string[];
}

interface PublicVariantRow {
	id: string;
	sku: string;
	attributes?: Record<string, string>;
	stockQuantity: number | null;
	prices?: Record<string, { amount: number; compareAtAmount?: number }>;
	imageMediaId?: string;
	imageUrl?: string;
}

function inStock(v: VariantOption): boolean {
	return v.stockQuantity === null || v.stockQuantity > 0;
}

function formatMoney(amountMinor: number, currency: string, locale: string): string {
	try {
		return new Intl.NumberFormat(locale, { style: "currency", currency }).format(
			amountMinor / minorUnitsFactor(currency),
		);
	} catch {
		return `${currency} ${amountMinor / minorUnitsFactor(currency)}`;
	}
}

/** One array for every render: the effect that follows `variants` would otherwise run on each. */
const NO_VARIANTS: VariantOption[] = [];

export default function AddToCartIsland({
	productId,
	variantId,
	variants: variantsProp = NO_VARIANTS,
	attributeKeys: attributeKeysProp = [],
	label,
	disabled = false,
	text,
	fetchVariants = false,
	basePriceMinor = null,
	compareAtMinor = null,
	currency: currencyProp,
	locale = "en-US",
	showSelection = false,
}: AddToCartIslandProps) {
	const addLabel = label ?? t("product.addToCart", text);
	const [adding, setAdding] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [mismatch, setMismatch] = useState<CurrencyMismatch | null>(null);
	const [otherSeller, setOtherSeller] = useState(false);
	const [selected, setSelected] = useState<Record<string, string>>(() => {
		if (!variantId) return {};
		const seed = variantsProp.find((v) => v.id === variantId);
		return seed?.attributes ? { ...seed.attributes } : {};
	});
	const [quantity, setQuantity] = useState(1);
	const [soldOut, setSoldOut] = useState(false);
	const [liveVariants, setLiveVariants] = useState<VariantOption[]>(variantsProp);

	const currency = currencyProp ?? liveVariants[0]?.currency ?? "USD";

	useEffect(() => {
		setLiveVariants(variantsProp);
	}, [variantsProp]);

	useEffect(() => {
		if (!fetchVariants || !productId) return;
		let cancelled = false;
		void fetch(
			`/_emdash/api/plugins/dashcommerce/products/variants?productId=${encodeURIComponent(productId)}`,
			{ credentials: "include" },
		)
			.then((res) => (res.ok ? res.json() : null))
			.then((body: { items?: PublicVariantRow[] } | null) => {
				if (cancelled || !body?.items) return;
				setLiveVariants(
					body.items.map((v) => ({
						id: v.id,
						sku: v.sku,
						attributes: v.attributes ?? {},
						stockQuantity: v.stockQuantity,
						priceMinor: v.prices?.[currency]?.amount ?? null,
						compareAtMinor: v.prices?.[currency]?.compareAtAmount ?? null,
						currency,
						...(v.imageMediaId ? { imageMediaId: v.imageMediaId } : {}),
						...(v.imageUrl ? { imageUrl: v.imageUrl } : {}),
					})),
				);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [fetchVariants, productId, currency]);

	useEffect(() => {
		if (!productId) return;
		let cancelled = false;
		void fetch(`/_emdash/api/plugins/dashcommerce/stock?ids=${encodeURIComponent(productId)}`, {
			credentials: "include",
		})
			.then((res) => (res.ok ? res.json() : null))
			.then(
				(
					body: {
						items?: Array<{
							onHand: number | null;
							tracked?: boolean;
							variants?: Array<{ variantId: string; onHand: number | null }>;
						}>;
					} | null,
				) => {
					if (cancelled || !body?.items?.[0]) return;
					const row = body.items[0];
					const live = variantId
						? (row.variants?.find((v) => v.variantId === variantId)?.onHand ?? row.onHand)
						: row.onHand;
					if (row.tracked && live !== null && live <= 0) setSoldOut(true);
				},
			)
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [productId, variantId]);

	const attributeKeys = useMemo(() => {
		if (attributeKeysProp.length > 0) return attributeKeysProp;
		const keys = new Set<string>();
		for (const v of liveVariants) {
			for (const k of Object.keys(v.attributes ?? {})) keys.add(k);
		}
		return Array.from(keys);
	}, [attributeKeysProp, liveVariants]);

	const matchedVariant = useMemo(() => {
		if (liveVariants.length === 0) return null;
		if (attributeKeys.length > 0) {
			const complete = attributeKeys.every((k) => Boolean(selected[k]));
			if (complete) {
				return (
					liveVariants.find((v) => attributeKeys.every((k) => v.attributes[k] === selected[k])) ??
					null
				);
			}
			if (Object.keys(selected).length > 0) return null;
		}
		if (variantId) return liveVariants.find((v) => v.id === variantId) ?? null;
		if (attributeKeys.length === 0) return liveVariants[0] ?? null;
		return null;
	}, [liveVariants, attributeKeys, selected, variantId]);

	const needsVariantPick =
		liveVariants.length > 0 && !variantId && !matchedVariant && attributeKeys.length > 0;

	const variantSoldOut = matchedVariant ? !inStock(matchedVariant) : false;
	const addDisabled = disabled || adding || needsVariantPick || soldOut || variantSoldOut;

	useEffect(() => {
		if (typeof window === "undefined") return;
		window.dispatchEvent(
			new CustomEvent("dashcommerce:variant-selected", {
				detail: {
					productId,
					variantId: matchedVariant?.id ?? null,
					sku: matchedVariant?.sku ?? null,
					imageMediaId: matchedVariant?.imageMediaId ?? null,
					imageUrl: matchedVariant?.imageUrl ?? null,
					priceMinor: matchedVariant?.priceMinor ?? basePriceMinor,
					compareAtMinor: matchedVariant?.compareAtMinor ?? compareAtMinor,
					currency,
					stockQuantity: matchedVariant?.stockQuantity ?? null,
				},
			}),
		);
	}, [productId, matchedVariant, basePriceMinor, compareAtMinor, currency]);

	async function switchCurrencyAndRetry(next: string) {
		setError(null);
		const res = await fetch("/_emdash/api/plugins/dashcommerce/cart/currency", {
			method: "POST",
			credentials: "include",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ currency: next }),
		});
		if (!res.ok) {
			const body = (await res.json().catch(() => ({}))) as { error?: unknown };
			setError(extractErrorMessage(body, t("product.switchCurrencyFailed", text, { cc: next })));
			return;
		}
		setMismatch(null);
		window.dispatchEvent(
			new CustomEvent("dashcommerce:currency-changed", { detail: { currency: next } }),
		);
		await add();
	}

	async function startNewCartAndRetry() {
		setError(null);
		const res = await fetch("/_emdash/api/plugins/dashcommerce/cart/clear", {
			method: "POST",
			credentials: "include",
		});
		if (!res.ok) {
			const body = (await res.json().catch(() => ({}))) as { error?: unknown };
			setError(extractErrorMessage(body, "Could not start a new cart"));
			return;
		}
		window.dispatchEvent(new CustomEvent("dashcommerce:cart-updated"));
		await add();
	}

	async function add() {
		if (!productId) {
			setError(t("product.missingId", text));
			return;
		}
		setError(null);
		setMismatch(null);
		setOtherSeller(false);
		setAdding(true);
		try {
			const res = await fetch("/_emdash/api/plugins/dashcommerce/cart/items", {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					productId,
					...(matchedVariant ? { variantId: matchedVariant.id } : variantId ? { variantId } : {}),
					quantity,
				}),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as {
					error?: unknown;
					code?: string;
					cartCurrency?: string;
					switchableCurrencies?: string[];
				};
				if (body.code === "insufficient_stock") {
					const available =
						typeof (body as { available?: unknown }).available === "number"
							? (body as { available: number }).available
							: null;
					setSoldOut(available === 0);
					setError(extractErrorMessage(body, t("product.notEnoughStock", text)));
					return;
				}
				if (
					body.code === "currency_not_priced" &&
					body.cartCurrency &&
					Array.isArray(body.switchableCurrencies) &&
					body.switchableCurrencies.length > 0
				) {
					setMismatch({
						code: "currency_not_priced",
						cartCurrency: body.cartCurrency,
						switchableCurrencies: body.switchableCurrencies,
					});
					setError(extractErrorMessage(body, t("product.notPriced", text)));
					return;
				}
				setOtherSeller(body.code === "one_seller_per_cart");
				setError(extractErrorMessage(body, t("product.addFailed", text, { status: res.status })));
				return;
			}
			window.dispatchEvent(new CustomEvent("dashcommerce:cart-updated"));
		} catch (err) {
			setError(extractErrorMessage(err, t("product.networkError", text)));
		} finally {
			setAdding(false);
		}
	}

	function optionDisabled(key: string, value: string): boolean {
		const candidates = liveVariants.filter((v) => {
			if (v.attributes[key] !== value) return false;
			return attributeKeys.every(
				(k) => k === key || !selected[k] || v.attributes[k] === selected[k],
			);
		});
		return candidates.length > 0 && candidates.every((v) => !inStock(v));
	}

	const displayPriceMinor = matchedVariant?.priceMinor ?? basePriceMinor;
	const displayCompareAt = matchedVariant?.compareAtMinor ?? compareAtMinor;
	const displayImage = matchedVariant?.imageUrl;

	return (
		<div className="dc-add-to-cart">
			{showSelection && (displayImage || displayPriceMinor != null || matchedVariant) && (
				<div className="dc-variant-selection">
					{displayImage && (
						<img className="dc-variant-image" src={displayImage} alt="" data-dc-variant-image />
					)}
					{displayPriceMinor != null && (
						<p className="dc-variant-price" data-dc-variant-price>
							{displayCompareAt != null && displayCompareAt > displayPriceMinor ? (
								<>
									<s>{formatMoney(displayCompareAt, currency, locale)}</s>{" "}
									<strong>{formatMoney(displayPriceMinor, currency, locale)}</strong>
								</>
							) : (
								<strong>{formatMoney(displayPriceMinor, currency, locale)}</strong>
							)}
						</p>
					)}
					{matchedVariant && (
						<p className="dc-variant-meta">
							SKU {matchedVariant.sku}
							{matchedVariant.stockQuantity !== null && (
								<>
									{" · "}
									{inStock(matchedVariant)
										? `${matchedVariant.stockQuantity} in stock`
										: "Out of stock"}
								</>
							)}
						</p>
					)}
				</div>
			)}
			{attributeKeys.length > 0 && (
				<div className="dc-variant-picker">
					{attributeKeys.map((key) => {
						const values = Array.from(
							new Set(liveVariants.map((v) => v.attributes[key]).filter(Boolean)),
						) as string[];
						return (
							<label key={key}>
								<span>{key}</span>
								<select
									value={selected[key] ?? ""}
									aria-label={key}
									onChange={(e) => setSelected({ ...selected, [key]: e.currentTarget.value })}
								>
									<option value="">{t("product.pickAttribute", text, { key })}</option>
									{values.map((v) => {
										const oos = optionDisabled(key, v);
										return (
											<option key={v} value={v} disabled={oos}>
												{oos ? `${v} (out of stock)` : v}
											</option>
										);
									})}
								</select>
							</label>
						);
					})}
				</div>
			)}
			<div className="dc-qty-row">
				<label>
					{t("product.qty", text)}{" "}
					<input
						type="number"
						min={1}
						value={quantity}
						onChange={(e) => setQuantity(Math.max(1, Number(e.currentTarget.value) || 1))}
					/>
				</label>
				<button type="button" disabled={addDisabled} onClick={add}>
					{adding
						? t("product.adding", text)
						: soldOut || variantSoldOut
							? t("product.soldOut", text)
							: needsVariantPick
								? t("product.pickVariant", text)
								: addLabel}
				</button>
			</div>
			{error && (
				<p role="alert" className="dc-add-to-cart__error">
					{error}
				</p>
			)}
			{mismatch && (
				<div
					className="dc-currency-mismatch"
					role="group"
					aria-label={t("product.switchCurrencyAria", text)}
				>
					{mismatch.switchableCurrencies.map((c) => (
						<button
							key={c}
							type="button"
							className="dc-currency-mismatch__btn"
							onClick={() => switchCurrencyAndRetry(c)}
						>
							{t("product.switchCurrencyAdd", text, { cc: c })}
						</button>
					))}
				</div>
			)}
			{otherSeller && (
				<div className="dc-currency-mismatch">
					<button
						type="button"
						className="dc-currency-mismatch__btn"
						onClick={startNewCartAndRetry}
					>
						Start a new cart
					</button>
				</div>
			)}
			<style>{`
				.dc-add-to-cart__error { color: var(--ember, #a00); margin: 0.5rem 0 0; font-size: 0.9em; }
				.dc-variant-picker {
					display: flex; flex-direction: column; gap: 0.75rem;
					margin: 0 0 1rem;
				}
				.dc-variant-picker label {
					display: flex; flex-direction: column; gap: 0.35rem;
					font-size: 0.85em; font-weight: 600;
					color: var(--text, #111);
				}
				.dc-variant-picker select {
					padding: 0.55rem 0.7rem;
					border: 1px solid var(--border, #ddd);
					border-radius: var(--radius, 4px);
					background: var(--surface, #fff);
					color: var(--text, #111);
					font-size: 1rem; font-weight: 400;
				}
				.dc-variant-selection { margin: 0 0 1rem; }
				.dc-variant-image {
					width: 100%; max-width: 12rem; aspect-ratio: 1 / 1;
					object-fit: cover; border-radius: var(--radius, 4px);
					border: 1px solid var(--border, #ddd);
					display: block; margin-bottom: 0.75rem;
				}
				.dc-variant-price { font-size: 1.35rem; margin: 0 0 0.35rem; color: var(--text, #111); }
				.dc-variant-price s { color: var(--text-muted, #666); font-weight: 400; }
				.dc-variant-meta { margin: 0; font-size: 0.85em; color: var(--text-muted, #666); }
				.dc-qty-row {
					display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem;
				}
				.dc-qty-row input[type="number"] {
					width: 4.5rem; padding: 0.45rem 0.5rem;
					border: 1px solid var(--border, #ddd);
					border-radius: var(--radius, 4px);
				}
				.dc-qty-row button {
					padding: 0.7rem 1.25rem;
					background: var(--accent, var(--gold, #111));
					color: var(--accent-on, #fff);
					border: 0; border-radius: var(--radius, 4px);
					font-weight: 600; cursor: pointer;
				}
				.dc-qty-row button:disabled { opacity: 0.55; cursor: not-allowed; }
				.dc-currency-mismatch {
					display: flex; flex-wrap: wrap; gap: 0.5rem;
					margin-top: 0.5rem;
				}
				.dc-currency-mismatch__btn {
					padding: 0.45rem 0.9rem;
					background: transparent;
					color: var(--accent, var(--gold, #111));
					border: 1px solid var(--accent, var(--gold, #111));
					border-radius: var(--radius, 4px);
					font-size: 0.85em;
					cursor: pointer;
					transition: background .15s, color .15s;
				}
				.dc-currency-mismatch__btn:hover {
					background: var(--accent, var(--gold, #111));
					color: var(--accent-on, #fff);
				}
			`}</style>
		</div>
	);
}
