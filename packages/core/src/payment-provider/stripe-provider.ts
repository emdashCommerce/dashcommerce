/**
 * Stripe adapter implementing PaymentProvider.
 *
 * Wraps existing `src/stripe/*` helpers. Does not change those modules.
 * `initCheckout` maps the full hosted-Checkout input (shipping, tax,
 * subscriptions, Connect) onto `createCheckoutSession`. `refund` takes a
 * PaymentIntent id (`paymentReference`) and never a Checkout Session id.
 */

import type { PluginContext } from "emdash";
import { format, money } from "../money";
import {
	type CheckoutLineItem,
	type CreateCheckoutSessionInput,
	type StripeCheckoutSession,
	createCheckoutSession,
	expireCheckoutSession,
	retrieveCheckoutSession,
} from "../stripe/checkout-sessions";
import { StripeApiError, type StripeClientOptions } from "../stripe/client";
import { listAccountCountries } from "../stripe/connect";
import { type StripePaymentIntent, retrievePaymentIntent } from "../stripe/payment-intents";
import {
	type StripeRefund,
	listRefunds,
	createRefund as stripeCreateRefund,
} from "../stripe/refunds";
import { verifyStripeSignature } from "../stripe/webhook-verify";
import { addressFromProviderSession, withBillingShippingFallback } from "./addresses";
import { RefundRefusedError } from "./errors";
import type {
	CancelCheckoutInput,
	CancelCheckoutResult,
	CreateRefundInput,
	InitCheckoutInput,
	InitCheckoutResult,
	NormalizedPaymentEvent,
	PaymentProvider,
	PaymentProviderCredentials,
	PaymentProviderRuntimeContext,
	PaymentStatusResult,
	RefundResult,
	VerifyWebhookInput,
	VerifyWebhookResult,
} from "./types";

/**
 * Statuses on which Stripe answered refund create with a readable refusal,
 * so no refund was made (for example `charge_already_refunded`). An
 * `idempotency_error` means another request with this key is in flight or
 * differs, so it stays unconfirmed, as do 429s, 5xx, network errors and
 * unreadable bodies.
 */
const STRIPE_REFUND_REFUSED_STATUSES = new Set([400, 401, 402, 403, 404]);
const MAX_STRIPE_REFUND_PAGES = 10;

/** A clear refusal of refund create as a {@link RefundRefusedError}; anything else as it was. */
function stripeRefundRefusal(err: unknown): unknown {
	if (
		err instanceof StripeApiError &&
		STRIPE_REFUND_REFUSED_STATUSES.has(err.status) &&
		!("raw" in err.body) &&
		(err.body.error as { type?: unknown } | undefined)?.type !== "idempotency_error"
	) {
		return new RefundRefusedError(err.message, { cause: err });
	}
	return err;
}

/**
 * The PaymentIntent's refund made for this request id, if any. A failed or
 * cancelled one doesn't count, so the refund can be tried again.
 */
async function findStripeRefundForRequest(
	ctx: PluginContext,
	client: StripeClientOptions,
	paymentIntent: string,
	refundRequestId: string,
): Promise<StripeRefund | undefined> {
	let startingAfter: string | undefined;
	for (let page = 0; page < MAX_STRIPE_REFUND_PAGES; page += 1) {
		const list = await listRefunds(ctx, paymentIntent, client, startingAfter);
		const match = list.data.find(
			(refund) =>
				refund.metadata?.refundRequestId === refundRequestId &&
				refund.status !== "failed" &&
				refund.status !== "canceled",
		);
		if (match) return match;
		const last = list.data.at(-1);
		if (!list.has_more || !last) return undefined;
		startingAfter = last.id;
	}
	throw new Error(
		`Stripe lists more than ${MAX_STRIPE_REFUND_PAGES} pages of refunds for one payment`,
	);
}

function stripeRefundReason(reason?: string): "duplicate" | "fraudulent" | "requested_by_customer" {
	if (reason === "duplicate" || reason === "fraudulent" || reason === "requested_by_customer") {
		return reason;
	}
	return "requested_by_customer";
}

function toStripeClient(credentials: PaymentProviderCredentials): StripeClientOptions {
	return { secretKey: credentials.secretKey };
}

function asPluginContext(ctx: PaymentProviderRuntimeContext): PluginContext {
	if (!ctx.http) {
		throw new Error("Stripe PaymentProvider requires ctx.http.fetch");
	}
	return ctx as unknown as PluginContext;
}

function mapLineItems(input: InitCheckoutInput): CheckoutLineItem[] {
	return input.lineItems.map((li) => ({
		amount: li.amount,
		currency: li.currency.toLowerCase(),
		name: li.name,
		quantity: li.quantity,
		...(li.description ? { description: li.description } : {}),
		...(li.images ? { images: li.images } : {}),
		...(li.metadata ? { metadata: li.metadata } : {}),
		...(li.recurring
			? {
					recurring: {
						interval: li.recurring.interval,
						intervalCount: li.recurring.intervalCount,
					},
				}
			: {}),
		...(li.taxBehavior ? { taxBehavior: li.taxBehavior } : {}),
	}));
}

/**
 * Pure mapping from the gateway-agnostic input onto the existing Stripe
 * Checkout Session helper. Exported so tests can assert hosted-parity
 * (shipping, tax, subscriptions, Connect) without hitting the network.
 */
export function toCreateCheckoutSessionInput(input: InitCheckoutInput): CreateCheckoutSessionInput {
	const mode = input.mode ?? "payment";
	const isSubscription = mode === "subscription";

	const mapped: CreateCheckoutSessionInput = {
		mode,
		successUrl: input.successUrl,
		cancelUrl: input.cancelUrl,
		lineItems: mapLineItems(input),
		...(input.customer.email ? { customerEmail: input.customer.email } : {}),
		clientReferenceId: input.clientReferenceId ?? input.orderDraftId,
		billingAddressCollection: input.billingAddressCollection ?? "auto",
		allowPromotionCodes: input.allowPromotionCodes ?? false,
		metadata: { orderDraftId: input.orderDraftId, ...input.metadata },
	};

	if (input.shippingAddressCollection) {
		mapped.shippingAddressCollection = input.shippingAddressCollection;
	}
	if (input.shippingOptions && input.shippingOptions.length > 0 && isSubscription) {
		// Stripe refuses `shipping_options` outside payment mode ("can only be
		// used in payment mode"). A paid rate becomes a line item that recurs
		// with the subscription, so every period's delivery is charged. A free
		// rate (such as local pickup) is simply left out. Shipping address
		// collection is allowed in subscription mode and is kept above. The
		// shopper can't pick between rates here, so only the first (the
		// method already chosen in the cart) is charged.
		// Limitation: under Stripe Tax this line is taxed with the account's
		// default product tax code, not Stripe's shipping tax code, so tax on
		// shipping can differ from what a payment-mode session would charge.
		const chosen = input.shippingOptions[0];
		const recurring = mapped.lineItems.find((li) => li.recurring)?.recurring;
		if (chosen && chosen.amount > 0) {
			mapped.lineItems.push({
				amount: chosen.amount,
				currency: chosen.currency.toLowerCase(),
				name: `Shipping · ${chosen.label}`,
				quantity: 1,
				metadata: { kind: "shipping", ...chosen.metadata },
				...(recurring ? { recurring } : {}),
				...(input.automaticTax ? { taxBehavior: "exclusive" as const } : {}),
			});
		}
	} else if (input.shippingOptions && input.shippingOptions.length > 0) {
		mapped.shippingOptions = input.shippingOptions.map((s) => ({
			displayName: s.label,
			amount: s.amount,
			currency: s.currency.toLowerCase(),
			...(s.deliveryDays ? { deliveryDays: s.deliveryDays } : {}),
			...(s.metadata ? { metadata: s.metadata } : {}),
		}));
	}
	if (input.automaticTax) mapped.automaticTax = true;
	if (input.discounts && input.discounts.length > 0) mapped.discounts = input.discounts;

	if (isSubscription) {
		if (input.subscriptionMetadata) {
			mapped.subscriptionMetadata = input.subscriptionMetadata;
		}
		if (input.subscriptionTrialPeriodDays !== undefined) {
			mapped.subscriptionTrialPeriodDays = input.subscriptionTrialPeriodDays;
		}
	} else {
		mapped.paymentIntentMetadata = {
			orderDraftId: input.orderDraftId,
			...input.paymentIntentMetadata,
		};
		if (input.paymentIntentReceiptEmail ?? input.customer.email) {
			mapped.paymentIntentReceiptEmail = input.paymentIntentReceiptEmail ?? input.customer.email;
		}
		if (input.transferData) mapped.paymentIntentTransferData = input.transferData;
		if (input.applicationFeeAmount !== undefined) {
			mapped.paymentIntentApplicationFeeAmount = input.applicationFeeAmount;
		}
	}

	return mapped;
}

function unhandled(
	providerEventType: string,
	raw: unknown,
	providerEventId?: string,
): NormalizedPaymentEvent {
	return {
		type: "unhandled",
		providerEventType,
		...(providerEventId ? { providerEventId } : {}),
		raw,
	};
}

/** The fields of a Stripe Dispute object core reads. */
interface StripeDispute {
	id?: string;
	amount?: number;
	currency?: string;
	payment_intent?: string | null;
	reason?: string;
	status?: string;
	evidence_details?: { due_by?: number | null };
}

/**
 * Stripe dispute status → core's. `warning_closed` ends an inquiry that
 * never became a chargeback, so the store keeps the money.
 */
const STRIPE_DISPUTE_STATUS: Record<string, "open" | "won" | "lost"> = {
	warning_needs_response: "open",
	warning_under_review: "open",
	needs_response: "open",
	under_review: "open",
	warning_closed: "won",
	won: "won",
	lost: "lost",
};

const STRIPE_DISPUTE_EVENTS = new Set([
	"charge.dispute.created",
	"charge.dispute.updated",
	"charge.dispute.closed",
]);

function disputeEvent(
	eventType: string,
	dispute: StripeDispute | undefined,
	raw: unknown,
	providerEventId?: string,
): NormalizedPaymentEvent {
	const status = dispute?.status ? STRIPE_DISPUTE_STATUS[dispute.status] : undefined;
	if (
		!providerEventId ||
		!dispute?.id ||
		!dispute.payment_intent ||
		!status ||
		typeof dispute.amount !== "number" ||
		!dispute.currency
	) {
		return unhandled(eventType, raw, providerEventId);
	}
	const dueBy = dispute.evidence_details?.due_by;
	return {
		type: "dispute.updated",
		providerId: "stripe",
		providerEventId,
		providerDisputeId: dispute.id,
		paymentReference: dispute.payment_intent,
		status,
		amount: dispute.amount,
		currency: dispute.currency.toUpperCase(),
		...(dispute.reason ? { reason: dispute.reason } : {}),
		...(typeof dueBy === "number" ? { dueAt: new Date(dueBy * 1000).toISOString() } : {}),
		raw,
	};
}

function parseStripeEvent(rawBody: string): {
	id?: string;
	type?: string;
	data?: { object: unknown };
} | null {
	try {
		return JSON.parse(rawBody) as {
			id?: string;
			type?: string;
			data?: { object: unknown };
		};
	} catch {
		return null;
	}
}

/**
 * Where a Checkout Session that Stripe wouldn't expire stands. A complete
 * session whose payment hasn't arrived (a bank debit, say) is processing.
 */
function sessionOutcome(session: StripeCheckoutSession): CancelCheckoutResult["status"] {
	if (session.status === "expired") return "cancelled";
	if (session.status === "complete") {
		return session.payment_status === "unpaid" ? "processing" : "paid";
	}
	throw new Error(`Stripe could not expire the checkout (status ${session.status ?? "unknown"})`);
}

export const stripePaymentProvider: PaymentProvider = {
	id: "stripe",
	label: "Stripe",
	description: "Cards, wallets and local payment methods worldwide.",
	brandColour: "#635BFF",
	capabilities: {
		coupons: true,
		connect: true,
		subscriptions: true,
	},
	collectsCustomerDetails: true,
	// On-page is Stripe Elements through checkout/create-intent, unchanged.
	checkoutStyles: ["hosted", "on_page"],

	supportsCurrency(currency: string): boolean {
		if (!currency || typeof currency !== "string") return false;
		return /^[A-Z]{3}$/.test(currency.trim().toUpperCase());
	},

	async initCheckout(
		ctx: PaymentProviderRuntimeContext,
		input: InitCheckoutInput,
		credentials: PaymentProviderCredentials,
	): Promise<InitCheckoutResult> {
		const session = await createCheckoutSession(
			asPluginContext(ctx),
			toCreateCheckoutSessionInput(input),
			toStripeClient(credentials),
			`cs:${input.orderDraftId}`,
		);
		if (!session.url) {
			throw new Error("Stripe did not return a hosted checkout URL");
		}
		return {
			kind: "redirect",
			checkoutReference: session.id,
			redirectUrl: session.url,
		};
	},

	async verifyWebhook(input: VerifyWebhookInput): Promise<VerifyWebhookResult> {
		const result = await verifyStripeSignature({
			payload: input.rawBody,
			signatureHeader: input.signatureHeader,
			secret: input.secret,
		});
		return { ok: result.ok, ...(result.reason ? { reason: result.reason } : {}) };
	},

	parseWebhookEvent(rawBody: string): NormalizedPaymentEvent {
		const event = parseStripeEvent(rawBody);
		if (!event) {
			return unhandled("unparseable", rawBody);
		}
		if (!event.type) {
			return unhandled("unknown", event, event.id);
		}

		const providerEventId = event.id;
		const sessionTypes = new Set([
			"checkout.session.completed",
			"checkout.session.async_payment_succeeded",
		]);

		if (sessionTypes.has(event.type)) {
			const session = event.data?.object as StripeCheckoutSession | undefined;
			const orderDraftId = session?.metadata?.orderDraftId ?? session?.client_reference_id;
			if (!session || !orderDraftId) {
				return unhandled(event.type, event, providerEventId);
			}
			if (session.mode === "subscription") {
				return unhandled(event.type, event, providerEventId);
			}
			if (session.payment_status !== "paid") {
				return unhandled(event.type, event, providerEventId);
			}
			if (!session.payment_intent) {
				// Never treat a Checkout Session id as the refundable payment id.
				return unhandled(event.type, event, providerEventId);
			}
			if (!providerEventId) {
				return unhandled(event.type, event);
			}

			const billingAddress = addressFromProviderSession(
				session.customer_details?.name,
				session.customer_details?.address,
				session.customer_details?.phone,
			);
			const shippingAddress = addressFromProviderSession(
				session.shipping_details?.name ?? session.customer_details?.name,
				session.shipping_details?.address ?? session.customer_details?.address,
				session.shipping_details?.phone ?? session.customer_details?.phone,
			);
			const resolved = withBillingShippingFallback(billingAddress, shippingAddress);

			return {
				type: "charge.succeeded",
				orderDraftId,
				providerId: "stripe",
				providerEventId,
				checkoutReference: session.id,
				paymentReference: session.payment_intent,
				amount: session.amount_total ?? 0,
				currency: (session.currency ?? "usd").toUpperCase(),
				customer: {
					email: session.customer_details?.email ?? "",
					name: session.customer_details?.name,
					phone: session.customer_details?.phone,
				},
				...resolved,
				channel: "card",
				raw: event,
			};
		}

		if (event.type === "payment_intent.succeeded") {
			const pi = event.data?.object as StripePaymentIntent | undefined;
			const orderDraftId = pi?.metadata?.orderDraftId;
			if (!pi || !orderDraftId || !providerEventId) {
				return unhandled(event.type, event, providerEventId);
			}
			return {
				type: "charge.succeeded",
				orderDraftId,
				providerId: "stripe",
				providerEventId,
				paymentReference: pi.id,
				amount: typeof pi.amount_received === "number" ? pi.amount_received : pi.amount,
				currency: (pi.currency ?? "usd").toUpperCase(),
				customer: { email: pi.receipt_email ?? "" },
				raw: event,
			};
		}

		if (
			event.type === "payment_intent.payment_failed" ||
			event.type === "payment_intent.canceled"
		) {
			const pi = event.data?.object as StripePaymentIntent | undefined;
			const orderDraftId = pi?.metadata?.orderDraftId;
			if (!pi || !orderDraftId || !providerEventId) {
				return unhandled(event.type, event, providerEventId);
			}
			return {
				type: "charge.failed",
				orderDraftId,
				providerId: "stripe",
				providerEventId,
				paymentReference: pi.id,
				reason: (pi as { last_payment_error?: { message?: string } }).last_payment_error?.message,
				raw: event,
			};
		}

		if (STRIPE_DISPUTE_EVENTS.has(event.type)) {
			return disputeEvent(
				event.type,
				event.data?.object as StripeDispute | undefined,
				event,
				providerEventId,
			);
		}

		return unhandled(event.type, event, providerEventId);
	},

	listPayoutCountries(ctx: PaymentProviderRuntimeContext, credentials: PaymentProviderCredentials) {
		return listAccountCountries(asPluginContext(ctx), toStripeClient(credentials));
	},

	async refund(
		ctx: PaymentProviderRuntimeContext,
		input: CreateRefundInput,
		credentials: PaymentProviderCredentials,
	): Promise<RefundResult> {
		const paymentReference = input.paymentReference?.trim() ?? "";
		const refundRequestId = input.refundRequestId?.trim() ?? "";
		if (!paymentReference) {
			throw new RefundRefusedError("Stripe refund requires paymentReference (PaymentIntent id)");
		}
		if (paymentReference.startsWith("cs_")) {
			throw new RefundRefusedError(
				"Stripe refund requires a PaymentIntent id (paymentReference), not a Checkout Session id",
			);
		}
		if (!refundRequestId) {
			throw new RefundRefusedError("Stripe refund requires refundRequestId for idempotency");
		}

		const pluginCtx = asPluginContext(ctx);
		const client = toStripeClient(credentials);
		// Stripe forgets an Idempotency-Key after 24 hours, so a later retry
		// finds the first refund by the request id in its metadata instead.
		const refund =
			(await findStripeRefundForRequest(pluginCtx, client, paymentReference, refundRequestId)) ??
			(await createStripeRefund(pluginCtx, client, paymentReference, refundRequestId, input));
		return {
			providerRefundId: refund.id,
			refundRequestId,
			status:
				refund.status === "succeeded"
					? "succeeded"
					: refund.status === "failed"
						? "failed"
						: "pending",
			amount: refund.amount,
			currency: refund.currency.toUpperCase(),
		};
	},

	formatAmount(amount: number, currency: string): string {
		return format(money(currency, amount));
	},

	/** Expires the Checkout Session; `checkoutReference` is the session id. */
	async cancelCheckout(
		ctx: PaymentProviderRuntimeContext,
		input: CancelCheckoutInput,
		credentials: PaymentProviderCredentials,
	): Promise<CancelCheckoutResult> {
		const pluginCtx = asPluginContext(ctx);
		const client = toStripeClient(credentials);
		try {
			await expireCheckoutSession(pluginCtx, input.checkoutReference, client);
			return { status: "cancelled" };
		} catch (err) {
			// Stripe answers 400 for a session that is no longer open.
			if (!(err instanceof StripeApiError) || err.status !== 400) throw err;
		}
		const session = await retrieveCheckoutSession(pluginCtx, input.checkoutReference, client);
		return { status: sessionOutcome(session) };
	},

	async getPaymentStatus(
		ctx: PaymentProviderRuntimeContext,
		paymentReference: string,
		credentials: PaymentProviderCredentials,
	): Promise<PaymentStatusResult> {
		const pi = await retrievePaymentIntent(
			asPluginContext(ctx),
			paymentReference,
			toStripeClient(credentials),
		);
		const amount = typeof pi.amount_received === "number" ? pi.amount_received : pi.amount;
		const status: PaymentStatusResult["status"] =
			pi.status === "succeeded"
				? "succeeded"
				: pi.status === "canceled" || pi.status === "payment_failed"
					? "failed"
					: "pending";
		return {
			status,
			paymentReference: pi.id,
			amount,
			currency: (pi.currency ?? "").toUpperCase(),
			...(status !== "succeeded" ? { reason: `stripe status ${pi.status}` } : {}),
		};
	},
};

/**
 * Creates the Stripe refund, tagged with the request id. A vendor order is a
 * destination charge: the vendor holds the money and the platform holds only
 * its fee. Unless the refund reverses that transfer, Stripe takes the whole
 * refund from the platform's balance. Asking Stripe covers orders placed
 * before this check existed.
 */
async function createStripeRefund(
	pluginCtx: PluginContext,
	client: ReturnType<typeof toStripeClient>,
	paymentReference: string,
	refundRequestId: string,
	input: CreateRefundInput,
) {
	const pi = await retrievePaymentIntent(pluginCtx, paymentReference, client);
	const paidToVendor = Boolean(pi.transfer_data?.destination);
	return stripeCreateRefund(
		pluginCtx,
		{
			paymentIntent: paymentReference,
			amount: input.amount,
			reason: stripeRefundReason(input.reason),
			metadata: { ...input.metadata, refundRequestId },
			...(paidToVendor ? { reverseTransfer: true } : {}),
			...(paidToVendor && pi.application_fee_amount ? { refundApplicationFee: true } : {}),
		},
		client,
		refundRequestId,
	).catch((err: unknown) => {
		throw stripeRefundRefusal(err);
	});
}
