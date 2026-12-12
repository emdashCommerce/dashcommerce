/**
 * Thrown by a provider's `initCheckout` when the provider refuses the cart's
 * currency, for example a Paystack account that isn't enabled for USD.
 * Core answers `create-session` with a 400 the customer can act on, instead
 * of a 500 that suggests trying again.
 *
 * Core recognises it by `code`, not `instanceof`, so a provider package
 * bundled with its own copy of core still works.
 */
export class CurrencyNotSupportedError extends Error {
	readonly code = "currency_not_supported";

	constructor(readonly currency: string) {
		super(`The payment provider does not accept ${currency} for this shop`);
		this.name = "CurrencyNotSupportedError";
	}
}

/**
 * Thrown by a provider's `initCheckout` when it can't send the vendor split
 * core planned, for example when the vendors' shares leave the shop nothing
 * to pay the provider's fee from. Core answers `create-session` with a 409
 * the customer can read, instead of a 500. Recognised by `code`, like
 * {@link CurrencyNotSupportedError}.
 */
export class SplitNotPossibleError extends Error {
	readonly code = "split_not_possible";

	constructor(message: string) {
		super(message);
		this.name = "SplitNotPossibleError";
	}
}

/** True for a {@link SplitNotPossibleError}, from any copy of core. */
export function isSplitNotPossibleError(err: unknown): err is SplitNotPossibleError {
	return (
		typeof err === "object" &&
		err !== null &&
		(err as { code?: unknown }).code === "split_not_possible"
	);
}

/** True for a {@link CurrencyNotSupportedError}, from any copy of core. */
export function isCurrencyNotSupportedError(err: unknown): err is CurrencyNotSupportedError {
	return (
		typeof err === "object" &&
		err !== null &&
		(err as { code?: unknown }).code === "currency_not_supported" &&
		typeof (err as { currency?: unknown }).currency === "string"
	);
}

/**
 * Thrown when the payment provider (or core, for a provider without the
 * feature) refuses a subscription action such as cancel or resume, for
 * example because the subscription is already inactive there. The admin
 * route answers with a 409 and this message, not a 500.
 *
 * Recognised by `code`, as {@link CurrencyNotSupportedError} is.
 */
export class SubscriptionActionRefusedError extends Error {
	readonly code = "subscription_action_refused";

	constructor(message: string) {
		super(message);
		this.name = "SubscriptionActionRefusedError";
	}
}

/** True for a {@link SubscriptionActionRefusedError}, from any copy of core. */
export function isSubscriptionActionRefusedError(
	err: unknown,
): err is SubscriptionActionRefusedError {
	return (
		typeof err === "object" &&
		err !== null &&
		(err as { code?: unknown }).code === "subscription_action_refused"
	);
}

/**
 * Thrown by a provider's `initCheckout` when it can't take this cart and the
 * shopper can fix it, for example a coupon on a Paystack subscription. Core
 * answers `create-session` with a 409 and this message, which the checkout
 * page shows, instead of a 500 that says to try again.
 *
 * Recognised by `code`, as {@link CurrencyNotSupportedError} is.
 */
export class CheckoutRefusedError extends Error {
	readonly code = "checkout_refused";

	constructor(message: string) {
		super(message);
		this.name = "CheckoutRefusedError";
	}
}

/** True for a {@link CheckoutRefusedError}, from any copy of core. */
export function isCheckoutRefusedError(err: unknown): err is CheckoutRefusedError {
	return (
		typeof err === "object" &&
		err !== null &&
		(err as { code?: unknown }).code === "checkout_refused" &&
		typeof (err as { message?: unknown }).message === "string"
	);
}

/**
 * Thrown by `startTrialSubscription` when the card that passed the check
 * can't be billed later, so the trial can't start. Core refunds the card
 * check, cancels the trial order and shows the shopper this message.
 *
 * Recognised by `code`, as {@link CheckoutRefusedError} is.
 */
export class TrialNotPossibleError extends Error {
	readonly code = "trial_not_possible";

	constructor(message: string) {
		super(message);
		this.name = "TrialNotPossibleError";
	}
}

/** True for a {@link TrialNotPossibleError}, from any copy of core. */
export function isTrialNotPossibleError(err: unknown): err is TrialNotPossibleError {
	return (
		typeof err === "object" &&
		err !== null &&
		(err as { code?: unknown }).code === "trial_not_possible" &&
		typeof (err as { message?: unknown }).message === "string"
	);
}
