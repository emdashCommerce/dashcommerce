import { type KvLike, loadPaymentProviderCredentials } from "./credentials";
import { getPaymentProvider } from "./registry";
import type { PaymentProviderRuntimeContext } from "./types";

export interface HostedCheckoutPaymentEvidence {
	providerId: string;
	draftId: string;
	checkoutReference: string;
	amountMinor: number;
	currency: string;
}

export type HostedCheckoutPaymentVerification =
	| { status: "pending" | "failed"; reason?: string }
	| {
			status: "review";
			reason: "invalid_evidence" | "provider_unavailable" | "reference" | "amount" | "currency";
	  }
	| { status: "verified"; payment: HostedCheckoutPaymentEvidence & { paymentReference: string } };

/**
 * Check a hosted payment against a saved checkout before settling it.
 * Callers must authorize access to the saved draft and read the expected values
 * from server-side state. Provider API errors propagate so callers can retry them.
 * Verification does not create an order or change the draft.
 */
export async function verifyHostedCheckoutPayment(
	ctx: PaymentProviderRuntimeContext & { kv: KvLike },
	expected: HostedCheckoutPaymentEvidence,
): Promise<HostedCheckoutPaymentVerification> {
	const { providerId, draftId, checkoutReference, amountMinor, currency } = expected;
	const expectedCurrency = currency.toUpperCase();
	if (
		!/^[a-f0-9]{32}$/.test(draftId) ||
		!checkoutReference.trim() ||
		!Number.isSafeInteger(amountMinor) ||
		amountMinor <= 0 ||
		!/^[A-Za-z]{3}$/.test(currency)
	) {
		return { status: "review", reason: "invalid_evidence" };
	}

	const provider = getPaymentProvider(providerId);
	if (!provider?.getPaymentStatus) return { status: "review", reason: "provider_unavailable" };
	const credentials = await loadPaymentProviderCredentials(ctx.kv, providerId);
	if (!credentials) return { status: "review", reason: "provider_unavailable" };

	const actual = await provider.getPaymentStatus(ctx, checkoutReference, credentials);
	if (actual.checkoutReference !== undefined && actual.checkoutReference !== checkoutReference) {
		return { status: "review", reason: "reference" };
	}
	if (actual.status !== "succeeded") {
		return { status: actual.status, ...(actual.reason ? { reason: actual.reason } : {}) };
	}
	const paymentReference = actual.paymentReference;
	if (
		!paymentReference?.trim() ||
		(actual.checkoutReference ?? paymentReference) !== checkoutReference
	) {
		return { status: "review", reason: "reference" };
	}
	if (actual.amount !== amountMinor) return { status: "review", reason: "amount" };
	if (actual.currency?.toUpperCase() !== expectedCurrency) {
		return { status: "review", reason: "currency" };
	}
	return {
		status: "verified",
		payment: { ...expected, currency: expectedCurrency, paymentReference },
	};
}
