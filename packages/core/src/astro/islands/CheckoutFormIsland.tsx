/**
 * CheckoutFormIsland — Stripe Elements checkout.
 *
 * The amount is fixed when the shopper presses Pay, as on hosted checkout
 * (Stripe's deferred-intent flow):
 *   1. Wait until the cart has `customerEmail` + `shippingAddress` set
 *      (the contact form on /checkout saves those, then dispatches
 *      `dashcommerce:cart-updated`).
 *   2. Render <Elements> in `mode: "payment"` with the cart's amount and
 *      currency. No PaymentIntent exists yet. The amount follows the cart,
 *      so a delivery option, location or coupon change updates it.
 *   3. On Pay: `elements.submit()` validates the card form, then
 *      POST /checkout/create-intent with the total the shopper saw. The
 *      server re-prices the cart and, if that total still stands, creates
 *      the PaymentIntent and holds the stock; otherwise it answers 409
 *      `cart_totals_changed` with the new cart for the shopper to check.
 *      Every press of Pay gets a fresh intent.
 *   4. `stripe.confirmPayment` with that client secret; Stripe handles 3DS
 *      and returns the shopper to `returnUrl` with "{orderDraftId}"
 *      substituted, where the thank-you page polls for the order.
 *
 * Peer-optional: @stripe/react-stripe-js + @stripe/stripe-js are lazy-
 * imported inside the island so sites that don't use DashCommerce
 * checkout don't need to install them.
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { extractErrorMessage } from "../extract-error-message";
import { minorUnitsFactor } from "../minor-units";
import { t, type StorefrontTextMap } from "../storefront-text";

export interface CheckoutFormIslandProps {
	publishableKey: string;
	returnUrl: string;
	text?: StorefrontTextMap;
}

interface Money {
	amount: number;
	currency: string;
}

/** The parts of the cart the payment form reads. */
export interface PayableCart {
	customerEmail?: string;
	shippingAddress?: unknown;
	total: Money;
	currency: string;
}

interface IntentResponse {
	clientSecret: string;
	orderDraftId: string;
	paymentIntentId: string;
}

const API = "/_emdash/api/plugins/dashcommerce";

/** The contact step is done: the cart has an email and a ship-to address. */
export function cartReadyForPayment(cart: Partial<PayableCart> | null | undefined): boolean {
	return Boolean(cart?.customerEmail?.includes("@") && cart.shippingAddress && cart.total);
}

/** Options for Stripe Elements before any PaymentIntent exists. */
export function deferredElementsOptions(cart: PayableCart): {
	mode: "payment";
	amount: number;
	currency: string;
} {
	return { mode: "payment", amount: cart.total.amount, currency: cart.total.currency.toLowerCase() };
}

function formatMoney(m: Money): string {
	try {
		return new Intl.NumberFormat(undefined, { style: "currency", currency: m.currency }).format(
			m.amount / minorUnitsFactor(m.currency),
		);
	} catch {
		return `${m.currency} ${m.amount / minorUnitsFactor(m.currency)}`;
	}
}

async function fetchCart(): Promise<PayableCart | null> {
	try {
		const res = await fetch(`${API}/cart`, { credentials: "include" });
		if (!res.ok) return null;
		const body = (await res.json()) as { cart?: PayableCart };
		return body.cart ?? null;
	} catch {
		return null;
	}
}

export default function CheckoutFormIsland({
	publishableKey,
	returnUrl,
	text,
}: CheckoutFormIslandProps) {
	const [cart, setCart] = useState<PayableCart | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [stripeModule, setStripeModule] =
		useState<typeof import("@stripe/react-stripe-js") | null>(null);
	const [stripePromise, setStripePromise] = useState<
		ReturnType<typeof import("@stripe/stripe-js").loadStripe> | null
	>(null);
	const loadingRef = useRef(false);

	const loadStripe = useCallback(async () => {
		if (loadingRef.current) return;
		loadingRef.current = true;
		try {
			const [reactStripe, stripeJs] = await Promise.all([
				import("@stripe/react-stripe-js"),
				import("@stripe/stripe-js"),
			]);
			setStripeModule(reactStripe);
			setStripePromise(stripeJs.loadStripe(publishableKey));
		} catch (err) {
			loadingRef.current = false;
			setError(extractErrorMessage(err, t("checkout.couldNotStart", text)));
		}
	}, [publishableKey, text]);

	// Follow the cart: show the form once the contact step is done, and keep
	// its amount in step with delivery, location and coupon changes.
	useEffect(() => {
		let cancelled = false;
		async function refresh() {
			const next = await fetchCart();
			if (cancelled || !cartReadyForPayment(next)) return;
			setCart(next);
			void loadStripe();
		}
		void refresh();
		const onCartUpdated = () => {
			void refresh();
		};
		window.addEventListener("dashcommerce:cart-updated", onCartUpdated);
		return () => {
			cancelled = true;
			window.removeEventListener("dashcommerce:cart-updated", onCartUpdated);
		};
	}, [loadStripe]);

	if (error) return <div role="alert">{t("checkout.unavailable", text, { error })}</div>;
	if (!cart || !stripeModule || !stripePromise) {
		return <div>{t("checkout.loading", text)}</div>;
	}
	// Stripe can't take a payment of nothing, and create-intent refuses it.
	if (cart.total.amount <= 0) {
		return (
			<div role="alert">
				{t("checkout.unavailable", text, { error: "Order total must be positive" })}
			</div>
		);
	}

	const { Elements } = stripeModule;
	return (
		<Elements stripe={stripePromise} options={deferredElementsOptions(cart)}>
			<InnerForm
				cart={cart}
				returnUrl={returnUrl}
				stripeModule={stripeModule}
				text={text}
				onCart={setCart}
			/>
		</Elements>
	);
}

function InnerForm({
	cart,
	returnUrl,
	stripeModule,
	text,
	onCart,
}: {
	cart: PayableCart;
	returnUrl: string;
	stripeModule: typeof import("@stripe/react-stripe-js");
	text?: StorefrontTextMap;
	onCart: (cart: PayableCart) => void;
}) {
	const { PaymentElement, useStripe, useElements } = stripeModule;
	const stripe = useStripe();
	const elements = useElements();
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// State updates land a render later; the ref stops a double tap from
	// making two intents.
	const busyRef = useRef(false);

	async function createIntent(shown: Money): Promise<IntentResponse | null> {
		const res = await fetch(`${API}/checkout/create-intent`, {
			method: "POST",
			credentials: "include",
			headers: { "Content-Type": "application/json" },
			// The server refuses if its re-priced total differs from what the
			// shopper saw, so they're never charged an amount they didn't see.
			body: JSON.stringify({ expectedTotal: shown }),
		});
		const body = (await res.json().catch(() => ({}))) as Partial<IntentResponse> & {
			error?: unknown;
			code?: string;
			cart?: PayableCart;
		};
		if (res.status === 409 && body.code === "cart_totals_changed" && body.cart) {
			// Show the new total and let the shopper check it before paying.
			onCart(body.cart);
			window.dispatchEvent(
				new CustomEvent("dashcommerce:cart-updated", { detail: { silent: true } }),
			);
			setError(t("checkout.totalChanged", text, { total: formatMoney(body.cart.total) }));
			return null;
		}
		if (res.status === 409 && body.code === "earlier_payment_processing") {
			setError(t("checkout.earlierPaymentProcessing", text));
			return null;
		}
		if (!res.ok || !body.clientSecret || !body.orderDraftId) {
			setError(extractErrorMessage(body, t("checkout.couldNotStart", text)));
			return null;
		}
		return body as IntentResponse;
	}

	async function onSubmit(e: FormEvent) {
		e.preventDefault();
		if (!stripe || !elements || busyRef.current) return;
		busyRef.current = true;
		setSubmitting(true);
		setError(null);
		try {
			const { error: submitError } = await elements.submit();
			if (submitError) {
				setError(extractErrorMessage(submitError, t("checkout.paymentFailed", text)));
				return;
			}
			const intent = await createIntent(cart.total);
			if (!intent) return;
			const { error: confirmError } = await stripe.confirmPayment({
				elements,
				clientSecret: intent.clientSecret,
				confirmParams: { return_url: returnUrl.replace("{orderDraftId}", intent.orderDraftId) },
			});
			if (confirmError) {
				setError(extractErrorMessage(confirmError, t("checkout.paymentFailed", text)));
			}
		} catch (err) {
			setError(extractErrorMessage(err, t("checkout.couldNotStart", text)));
		} finally {
			busyRef.current = false;
			setSubmitting(false);
		}
	}

	return (
		<form onSubmit={onSubmit} className="dc-checkout-form">
			<PaymentElement />
			<button
				type="submit"
				className="dc-checkout-form__submit"
				disabled={!stripe || submitting}
			>
				{submitting ? t("checkout.processing", text) : t("checkout.payNow", text)}
			</button>
			{error && (
				<p role="alert" className="dc-checkout-form__error">
					{error}
				</p>
			)}
			<style>{`
				.dc-checkout-form__submit {
					margin-top: 16px;
					padding: 0.75rem 1.5rem;
					background: var(--accent, var(--gold, #111));
					color: var(--accent-on, #fff);
					border: 0;
					border-radius: var(--radius, 4px);
					cursor: pointer;
					font-weight: 500;
					transition: background .2s, filter .2s;
				}
				.dc-checkout-form__submit:hover:not(:disabled) {
					background: var(--gold-light, var(--accent, #333));
					filter: brightness(1.08);
				}
				.dc-checkout-form__submit:disabled { opacity: 0.6; cursor: not-allowed; }
				.dc-checkout-form__error { color: var(--ember, #a00); }
			`}</style>
		</form>
	);
}
