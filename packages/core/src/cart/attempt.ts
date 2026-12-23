/**
 * A shopper's latest checkout attempt, so pressing Pay again can stop the
 * earlier one at the provider before starting the next. Without that, both
 * stay payable and the shopper can be charged twice.
 *
 * One record per cart session (`attempt:{sessionId}`), overwritten by each
 * attempt and deleted when that attempt's order is created or its Stripe
 * Checkout Session ends without one. It has no expiry: it is small, and a
 * later attempt replaces it.
 */

import type { PluginContext } from "emdash";
import { getPaymentProvider, loadPaymentProviderCredentials } from "../payment-provider";
import type { CancelCheckoutResult } from "../payment-provider";
import { StripeApiError } from "../stripe/client";
import { cancelPaymentIntent, retrievePaymentIntent } from "../stripe/payment-intents";

export interface CheckoutAttempt {
	orderDraftId: string;
	providerId: string;
	/**
	 * `intent`: a Stripe PaymentIntent core made for the card form
	 * (checkout/create-intent); `reference` is its id. `checkout`: a
	 * provider checkout from `initCheckout`; `reference` is its
	 * `checkoutReference`.
	 */
	kind: "intent" | "checkout";
	reference: string;
	/** A hosted checkout's payment page. */
	checkoutUrl?: string;
	startedAt: string;
}

/** Refusal when the earlier attempt may already be paid. */
export const EARLIER_PAYMENT_PROCESSING = {
	error:
		"Your earlier payment is still going through. Check your email for a receipt before paying again.",
	code: "earlier_payment_processing",
} as const;

export function attemptKey(sessionId: string): string {
	return `attempt:${sessionId}`;
}

/** Remember the attempt just started. A failed write only loses the stop. */
export async function recordAttempt(
	ctx: PluginContext,
	sessionId: string,
	attempt: Omit<CheckoutAttempt, "startedAt">,
): Promise<void> {
	try {
		const record: CheckoutAttempt = { ...attempt, startedAt: new Date().toISOString() };
		await ctx.kv.set(attemptKey(sessionId), record);
	} catch (err) {
		ctx.log.warn("Could not record the checkout attempt", {
			orderDraftId: attempt.orderDraftId,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

/**
 * Forget the attempt once its order exists or it can't be paid. A record naming a later
 * attempt is kept: that one may still be open.
 */
export async function clearAttempt(
	ctx: PluginContext,
	sessionId: string,
	orderDraftId: string,
): Promise<void> {
	try {
		const attempt = await ctx.kv.get<CheckoutAttempt>(attemptKey(sessionId));
		if (attempt?.orderDraftId === orderDraftId) await ctx.kv.delete(attemptKey(sessionId));
	} catch (err) {
		ctx.log.warn("Could not clear the checkout attempt", {
			orderDraftId,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

/**
 * Stop the shopper's earlier attempt before a new one starts. Returns
 * `false` when it may already be paid, so the caller refuses the new one.
 * A provider error lets the new attempt go ahead: a shopper is never
 * blocked by an outage, and a late payment is still held as a duplicate.
 */
export async function stopEarlierAttempt(ctx: PluginContext, sessionId: string): Promise<boolean> {
	let attempt: CheckoutAttempt | null;
	try {
		attempt = await ctx.kv.get<CheckoutAttempt>(attemptKey(sessionId));
	} catch (err) {
		ctx.log.warn("Could not read the earlier checkout attempt", {
			error: err instanceof Error ? err.message : String(err),
		});
		return true;
	}
	if (!attempt?.reference) return true;
	try {
		const status = await stopAttempt(ctx, attempt);
		if (status === null) return true;
		if (status === "cancelled") {
			await ctx.kv.delete(attemptKey(sessionId));
			return true;
		}
		ctx.log.info("Earlier checkout attempt may be paid; new attempt refused", {
			orderDraftId: attempt.orderDraftId,
			providerId: attempt.providerId,
			status,
		});
		return false;
	} catch (err) {
		ctx.log.warn("Could not stop the earlier checkout attempt; starting the new one anyway", {
			orderDraftId: attempt.orderDraftId,
			providerId: attempt.providerId,
			error: err instanceof Error ? err.message : String(err),
		});
		return true;
	}
}

/** `null` when there is no way to stop it (no method or no credentials). */
async function stopAttempt(
	ctx: PluginContext,
	attempt: CheckoutAttempt,
): Promise<CancelCheckoutResult["status"] | null> {
	if (attempt.kind === "intent") {
		const credentials = await loadPaymentProviderCredentials(ctx.kv, attempt.providerId);
		if (!credentials) return null;
		return cancelIntent(ctx, attempt.reference, credentials.secretKey);
	}
	// Check the method first: a provider without it needs no credential read.
	const provider = getPaymentProvider(attempt.providerId);
	if (!provider?.cancelCheckout) return null;
	const credentials = await loadPaymentProviderCredentials(ctx.kv, attempt.providerId);
	if (!credentials) return null;
	const result = await provider.cancelCheckout(
		ctx,
		{
			checkoutReference: attempt.reference,
			...(attempt.checkoutUrl ? { checkoutUrl: attempt.checkoutUrl } : {}),
			orderDraftId: attempt.orderDraftId,
		},
		credentials,
	);
	if (!["cancelled", "paid", "processing"].includes(result?.status)) {
		throw new Error(`cancelCheckout returned an unknown status: ${JSON.stringify(result)}`);
	}
	return result.status;
}

/** Cancel the card form's PaymentIntent, or say why Stripe wouldn't. */
async function cancelIntent(
	ctx: PluginContext,
	paymentIntentId: string,
	secretKey: string,
): Promise<CancelCheckoutResult["status"]> {
	const client = { secretKey };
	try {
		await cancelPaymentIntent(ctx, paymentIntentId, client);
		return "cancelled";
	} catch (err) {
		// Stripe answers 400 for an intent it can no longer cancel.
		if (!(err instanceof StripeApiError) || err.status !== 400) throw err;
	}
	const pi = await retrievePaymentIntent(ctx, paymentIntentId, client);
	if (pi.status === "canceled") return "cancelled";
	if (pi.status === "succeeded") return "paid";
	if (pi.status === "processing" || pi.status === "requires_capture") return "processing";
	throw new Error(`Stripe could not cancel the payment (status ${pi.status})`);
}
