/**
 * Checkout webhook endpoint — public, signature-verified via the
 * PaymentProvider chosen by `resolveWebhookProvider()` (signature header
 * / `?provider=` / settings). Default `"stripe"`. Stripe events still
 * verify after the merchant switches `settings:paymentProvider` as long
 * as `stripe-signature` is present and Stripe webhook creds remain.
 *
 *   POST /checkout/webhook
 *
 * The body is read raw for HMAC verification. Stripe events still dispatch
 * on `event.type` so subscriptions, Connect, refunds, and hosted-session
 * address merge keep current behaviour:

 *
 *   payment_intent.succeeded  → createOrderFromPaymentIntent
 *   checkout.session.completed / async_payment_succeeded → hosted order (paid only)
 *   payment_intent.payment_failed / canceled → release stock lock
 *   charge.refunded           → recordRefundFromWebhook (idempotent dedup)
 *   refund.updated            → status update on refund row
 *   charge.dispute.*          → applyDisputeUpdate (record, alert, count a loss)
 *   customer.subscription.*   → phase 7 (no-op here)
 *   invoice.*                 → phase 7 (no-op here)
 *
 * We always return 200 on duplicates (idempotency) and on handled events.
 * On signature failure we return 400. Any unhandled processing error
 * surfaces as 500 — Stripe will retry.
 */

import type { PluginContext, RouteContext, StorageCollection } from "emdash";
import { clearAttempt } from "../cart/attempt";
import { deleteLock, getLock } from "../cart/lock";
import { clear as clearCart } from "../cart/store";
import { regionCode } from "../data/regions";
import { sendSubscriptionRenewed, sendVendorActivated, sendVendorPayout } from "../emails";
import { money } from "../money";
import {
	createOrderFromPaymentIntent,
	findOrderByPaymentIntent,
	isOrderCreationInProgress,
	loadOrderItems,
} from "../orders/create";
import {
	type DisputeEvent,
	type SubscriptionPaymentResolver,
	applyDisputeUpdate,
	applyPendingDisputes,
} from "../orders/dispute";
import { applyProviderRefundUpdate, recordRefundFromWebhook } from "../orders/refund";
import {
	type HostedCheckoutPaymentEvidence,
	type NormalizedPaymentEvent,
	type PaymentProvider,
	type PaymentProviderAddress,
	type ProviderSubscriptionInfo,
	loadPaymentProviderCredentials,
	requirePaymentProvider,
	resolveWebhookProvider,
} from "../payment-provider";
import type { StripeCheckoutSession, StripeSessionAddress } from "../stripe/checkout-sessions";
import type { StripeClientOptions } from "../stripe/client";
import type { StripeAccount, StripePayout } from "../stripe/connect";
import type { StripePaymentIntent } from "../stripe/payment-intents";
import { retrievePaymentIntent } from "../stripe/payment-intents";
import type { StripeRefund } from "../stripe/refunds";
import {
	type StripeInvoice,
	type StripeSubscription,
	invoicePaymentIntentId,
	subscriptionPaymentForIntent,
} from "../stripe/subscriptions";
import {
	TrialStartPending,
	applyCardCheckRefundUpdate,
	cardCheckOf,
	finishCardCheckTrial,
	newCardCheck,
} from "../subscriptions/card-check";
import {
	findSubscription,
	linkFirstPeriodOrder,
	subsStore,
	upsertFromStripe,
	upsertInvoiceFromStripe,
} from "../subscriptions/create";
import { handleInvoicePaymentFailed } from "../subscriptions/dunning";
import { recordStripeInvoiceRefund } from "../subscriptions/invoice-refunds";
import {
	addSubscriptionInterval,
	applyPendingProviderSubscriptionEvents,
	applyProviderSubscriptionEvent,
	findProviderSubscription,
	findSubscriptionForEvent,
	holdProviderSubscriptionEvent,
	recordProviderSubscriptionInvoice,
	upsertProviderSubscription,
} from "../subscriptions/provider";
import { subscriptionManageUrl } from "../subscriptions/tokens";
import type { CartState, StripeEventRecord } from "../types";
import type {
	Address,
	CountryCode,
	CurrencyCode,
	Customer,
	Order,
	OrderProviderSplit,
	Vendor,
} from "../types";
import { randomId } from "../util/ids";
import { isUniqueViolation } from "../util/storage";
import { findVendorByStripeAccountId, upsertVendorFromStripeAccount } from "../vendors/onboarding";
import { recordPayoutFromStripe } from "../vendors/payouts";
import { type CheckoutDraftSnapshot, draftKey } from "./checkout";

/**
 * An event a Stripe "Connected accounts" destination may deliver for us to
 * act on: `account.updated` about the account it came from, or `payout.*`
 * from a connected account.
 */
function isOwnConnectedAccountEvent(payload: string): boolean {
	try {
		const event = JSON.parse(payload) as {
			type?: unknown;
			account?: unknown;
			data?: { object?: { id?: unknown } };
		};
		if (typeof event.account !== "string" || !event.account) return false;
		if (event.type === "account.updated") return event.data?.object?.id === event.account;
		return typeof event.type === "string" && event.type.startsWith("payout.");
	} catch {
		return false;
	}
}

type StripeEventsStore = StorageCollection<StripeEventRecord>;
function stripeEventsStore(ctx: PluginContext): StripeEventsStore {
	return (ctx.storage as unknown as { stripe_events: StripeEventsStore }).stripe_events;
}

type OrdersStore = StorageCollection<Order>;
function ordersStore(ctx: PluginContext): OrdersStore {
	return (ctx.storage as unknown as { orders: OrdersStore }).orders;
}

type VendorsStore = StorageCollection<Vendor>;
function vendorsStore(ctx: PluginContext): VendorsStore {
	return (ctx.storage as unknown as { vendors: VendorsStore }).vendors;
}

/**
 * Insert an event-dedup row. Returns `true` if this is a fresh event
 * and the caller should proceed with processing; `false` if a previous
 * delivery already wrote the row (webhook retry — skip).
 *
 * We record the row BEFORE handler side effects to close the window
 * between delivery and side-effect commit. If handler work fails after
 * the record is written, Stripe's retry will see the dedup hit and
 * skip — operator intervention is required. That's the right
 * trade-off: a duplicate dunning email or duplicate stock decrement is
 * worse than a rare dropped event that the merchant can replay
 * manually from the Stripe dashboard.
 *
 * Release the record on {@link ConfirmationFailure} or {@link RetryableWebhookError}
 * when verification failed or the handler can resume a partially applied operation.
 *
 * Returns the new row id, or `null` for a duplicate delivery.
 */
async function recordStripeEvent(
	ctx: PluginContext,
	stripeEventId: string,
	type: string,
	providerId: string,
): Promise<string | null> {
	try {
		const id = randomId();
		await stripeEventsStore(ctx).put(id, {
			id,
			stripeEventId,
			type,
			createdAt: new Date().toISOString(),
		});
		return id;
	} catch (err) {
		if (isUniqueViolation(err)) {
			ctx.log.info("Webhook deduped", { providerId, eventId: stripeEventId, type });
			return null;
		}
		throw err;
	}
}

/**
 * Thrown when a handler cannot confirm the payment with the provider (the
 * live retrieve failed, or did not report it paid). It is thrown before any
 * order, stock or email side effect, so a retry is safe.
 */
class ConfirmationFailure extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfirmationFailure";
	}
}

class RetryableWebhookError extends Error {}

function assertDraftProvider(snapshot: CheckoutDraftSnapshot, providerId: string): void {
	if (snapshot.providerId && snapshot.providerId !== providerId) {
		throw new ConfirmationFailure("Payment provider does not match the checkout draft");
	}
	// A new hosted draft records its provider before the API returns its session reference.
	if (snapshot.providerId && !snapshot.checkoutReference) {
		throw new ConfirmationFailure("Checkout session is still being initialized");
	}
}

function assertDraftReference(snapshot: CheckoutDraftSnapshot, reference?: string): void {
	if (snapshot.checkoutReference && snapshot.checkoutReference !== reference) {
		throw new ConfirmationFailure("Payment reference does not match the checkout draft");
	}
}

async function releaseCheckoutLock(
	ctx: PluginContext,
	orderDraftId: string | undefined,
	providerId: string,
	checkoutReference?: string,
): Promise<void> {
	if (!orderDraftId || !(await getLock(ctx, orderDraftId))) return;
	const snapshot = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(orderDraftId));
	if (snapshot) {
		assertDraftProvider(snapshot, providerId);
		assertDraftReference(snapshot, checkoutReference);
	}
	await deleteLock(ctx, orderDraftId);
}

/** Let the provider's retry through after a {@link ConfirmationFailure} or {@link RetryableWebhookError}. */
async function releaseEventRecord(
	ctx: PluginContext,
	rowId: string | null,
	err: unknown,
): Promise<void> {
	if (!rowId || (!(err instanceof ConfirmationFailure) && !(err instanceof RetryableWebhookError)))
		return;
	try {
		await stripeEventsStore(ctx).delete(rowId);
	} catch (deleteErr) {
		ctx.log.error("Could not release webhook dedup record; the retry will be skipped", {
			rowId,
			error: deleteErr instanceof Error ? deleteErr.message : String(deleteErr),
		});
	}
}

async function handlePaymentIntentSucceeded(
	ctx: PluginContext,
	pi: StripePaymentIntent,
): Promise<Response> {
	const orderDraftId = pi.metadata?.orderDraftId;
	if (!orderDraftId) {
		ctx.log.warn("payment_intent.succeeded missing orderDraftId in metadata", { piId: pi.id });
		return new Response(JSON.stringify({ received: true, skipped: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	// Hosted-checkout PIs are owned by `checkout.session.completed` —
	// that handler has `session.customer_details` + `shipping_details`
	// which we NEED to populate the order. If this event wins the race
	// we'd throw on the missing-address check. Short-circuit and let
	// session.completed be authoritative. If session.completed already
	// ran, it created the order — the next check catches that too.
	if (pi.metadata?.checkoutMode === "hosted") {
		const existing = await findOrderByPaymentIntent(ctx, pi.id);
		if (existing) {
			return new Response(JSON.stringify({ received: true, duplicate: true }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}
		return new Response(JSON.stringify({ received: true, deferredToSessionCompleted: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	// Idempotent: return on duplicate
	const existing = await findOrderByPaymentIntent(ctx, pi.id);
	if (existing) {
		return new Response(JSON.stringify({ received: true, duplicate: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	const snapshot = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(orderDraftId));
	if (!snapshot) {
		ctx.log.error("No cart snapshot for orderDraftId", { orderDraftId, piId: pi.id });
		return new Response(JSON.stringify({ error: "Missing draft snapshot" }), {
			status: 500,
			headers: { "Content-Type": "application/json" },
		});
	}

	assertDraftProvider(snapshot, "stripe");
	assertDraftReference(snapshot, pi.id);
	const cart: CartState = snapshot.cart;
	const { order, duplicate } = await createOrderFromPaymentIntent(ctx, {
		paymentIntent: pi,
		cartSnapshot: cart,
		orderDraftId,
	});
	await applyPendingDisputes(ctx, order);

	if (!duplicate) {
		await ctx.kv.delete(draftKey(orderDraftId));
		// Cart is fulfilled — wipe it so the buyer's next page load
		// gets a fresh empty cart keyed by the same session cookie.
		// Safe under webhook retries because the `duplicate` short-circuit
		// above guards against re-entry on the same PI.
		try {
			await clearCart(ctx, cart.sessionId);
		} catch (err) {
			ctx.log.warn("Failed to clear cart after order", {
				sessionId: cart.sessionId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	return new Response(
		JSON.stringify({ received: true, orderId: order.id, orderNumber: order.orderNumber }),
		{ status: 200, headers: { "Content-Type": "application/json" } },
	);
}

/**
 * Split a Stripe "name" string into first/last. Stripe sends a single
 * combined `name` field on customer_details / shipping_details; our
 * Address type wants them separately. We take everything before the
 * first space as first name, rest as last — good enough for order
 * fulfillment. Operators can edit on the order page.
 */
function splitName(name: string | undefined): { firstName: string; lastName: string } {
	const s = (name ?? "").trim();
	if (!s) return { firstName: "", lastName: "" };
	const idx = s.indexOf(" ");
	if (idx === -1) return { firstName: s, lastName: "" };
	return { firstName: s.slice(0, idx), lastName: s.slice(idx + 1).trim() };
}

function addressFromSession(
	name: string | undefined,
	addr: StripeSessionAddress | undefined,
	phone?: string,
): Address | null {
	if (!addr || !addr.country) return null;
	const { firstName, lastName } = splitName(name);
	return {
		firstName,
		lastName,
		line1: addr.line1 ?? "",
		...(addr.line2 ? { line2: addr.line2 } : {}),
		city: addr.city ?? "",
		// Stripe's state is free text ("Nairobi"); store the ISO code we know.
		region: regionCode(addr.country, addr.state ?? ""),
		postalCode: addr.postal_code ?? "",
		country: addr.country.toUpperCase() as CountryCode,
		...(phone ? { phone } : {}),
	};
}

/**
 * The ship-to address the payment page collected, with the region the cart
 * priced shipping on. The shopper chose that region before paying (hosted
 * checkout asks for it when a zone names regions); the payment page's own
 * region field is free text and may say something else.
 */
function keepCartRegion(collected: Address, cartAddress: Address | undefined): Address {
	if (!cartAddress?.region || cartAddress.country !== collected.country) return collected;
	return { ...collected, region: cartAddress.region };
}

/**
 * The cart snapshot with the contact details the Stripe session collected.
 * Stripe is canonical here: a customer who typed a different email or
 * address on Stripe's page overrides the partial we captured pre-redirect.
 * Returns `null` when neither a billing nor a shipping address is known.
 */
function cartWithSessionDetails(
	snapshotCart: CartState,
	session: StripeCheckoutSession,
): CartState | null {
	const collectedShipping = addressFromSession(
		session.shipping_details?.name ?? session.customer_details?.name,
		session.shipping_details?.address ?? session.customer_details?.address,
		session.shipping_details?.phone ?? session.customer_details?.phone,
	);
	const shippingAddr = collectedShipping
		? keepCartRegion(collectedShipping, snapshotCart.shippingAddress)
		: null;
	const billingAddr = addressFromSession(
		session.customer_details?.name,
		session.customer_details?.address,
		session.customer_details?.phone,
	);

	const cart: CartState = {
		...snapshotCart,
		...(session.customer_details?.email ? { customerEmail: session.customer_details.email } : {}),
		...(shippingAddr ? { shippingAddress: shippingAddr } : {}),
		...(billingAddr
			? { billingAddress: billingAddr }
			: shippingAddr
				? { billingAddress: shippingAddr }
				: {}),
	};

	// Digital-only carts legitimately have no shipping address; fall back
	// to the billing address for the shipping slot so the order-creation
	// precondition holds.
	if (cart.billingAddress && !cart.shippingAddress) {
		cart.shippingAddress = cart.billingAddress;
	} else if (cart.shippingAddress && !cart.billingAddress) {
		cart.billingAddress = cart.shippingAddress;
	} else if (!cart.billingAddress && !cart.shippingAddress) {
		return null;
	}
	return cart;
}

async function loadStripeClient(ctx: PluginContext): Promise<StripeClientOptions | null> {
	const secret = await ctx.kv.get<string>("settings:stripeSecretKey");
	if (!secret) return null;
	return { secretKey: secret };
}

type CustomersStore = StorageCollection<Customer>;
function customersStore(ctx: PluginContext): CustomersStore {
	return (ctx.storage as unknown as { customers: CustomersStore }).customers;
}

/**
 * Find-or-create a customer row keyed on email, and stamp the Stripe
 * customer id onto it. Called from the subscription-mode branch of
 * `checkout.session.completed` so the later `customer.subscription.*`
 * webhooks can resolve the customer via `stripeCustomerId` lookup (see
 * `subscriptions/create.ts#resolveCustomerId`).
 *
 * Does NOT increment order counters or spend totals — those belong to
 * the order path.
 */
export async function linkStripeCustomer(
	ctx: PluginContext,
	rawEmail: string,
	stripeCustomerId: string,
): Promise<Customer> {
	// Checkout stores emails lowercased; Stripe returns them as typed.
	const email = rawEmail.trim().toLowerCase();
	const existingResult = await customersStore(ctx).query({
		where: { email },
		limit: 1,
	});
	const existingRow = existingResult.items[0];
	const now = new Date().toISOString();

	if (existingRow) {
		const prev = { ...(existingRow.data as Customer), id: existingRow.id };
		if (prev.stripeCustomerId === stripeCustomerId) return prev;
		const updated: Customer = {
			...prev,
			stripeCustomerId: prev.stripeCustomerId ?? stripeCustomerId,
			updatedAt: now,
		};
		await customersStore(ctx).put(updated.id, updated);
		return updated;
	}

	const fresh: Customer = {
		id: randomId(),
		email,
		stripeCustomerId,
		ordersCount: 0,
		totalSpent: {},
		acceptsMarketing: false,
		createdAt: now,
		updatedAt: now,
	};
	await customersStore(ctx).put(fresh.id, fresh);
	return fresh;
}

/**
 * The order a free trial creates: the items, nothing charged. A trial
 * discount covers the items, and shipping and tax start with the first paid
 * period, so the order's total is 0 and matches what was paid.
 */
function trialCart(cart: CartState): CartState {
	const cc = cart.currency;
	return {
		...cart,
		coupons: [],
		discountTotal: cart.subtotal,
		shippingTotal: money(cc, 0),
		...(cart.shippingMethod
			? { shippingMethod: { ...cart.shippingMethod, amount: money(cc, 0) } }
			: {}),
		taxLines: [],
		taxTotal: money(cc, 0),
		total: money(cc, 0),
	};
}

/**
 * Store the PaymentIntent that paid the first invoice as the order's payment
 * reference, so the admin can refund it (Stripe refuses a refund against the
 * subscription id). The order stays keyed on the subscription id. A failure
 * here leaves the order as it was: it's already paid.
 */
async function recordFirstInvoicePayment(
	ctx: PluginContext,
	order: Order,
	session: StripeCheckoutSession,
	stripeSubscriptionId: string,
): Promise<Order> {
	if (
		!session.invoice ||
		(order.paymentReference && order.paymentReference !== stripeSubscriptionId)
	) {
		return order;
	}
	try {
		const client = await loadStripeClient(ctx);
		if (!client) return order;
		const paymentIntentId = await invoicePaymentIntentId(ctx, session.invoice, client);
		if (!paymentIntentId) return order;
		const updated: Order = {
			...order,
			paymentReference: paymentIntentId,
			updatedAt: new Date().toISOString(),
		};
		await (ctx.storage as unknown as { orders: StorageCollection<Order> }).orders.put(
			order.id,
			updated,
		);
		return updated;
	} catch (err) {
		ctx.log.warn("Could not record the payment of a subscription's first invoice", {
			orderId: order.id,
			invoiceId: session.invoice,
			error: err instanceof Error ? err.message : String(err),
		});
		return order;
	}
}

/**
 * A paid Stripe subscription checkout, or a free trial: create the
 * first-period order so the thank-you page confirms it, decrement stock and
 * release the lock through the same `createOrderFromPaymentIntent` path as
 * every other order. A trial's order is for 0 (see {@link trialCart}).
 *
 * The order is keyed on the Stripe subscription id: one checkout, one
 * subscription, one first-period order. Retries find the order by it, and
 * `customer.subscription.*` uses it to link the order when that event
 * lands second. `invoice.paid` and `payment_intent.succeeded` never create
 * an order for a subscription invoice, so they cannot add a second one.
 * Refunds use the first invoice's PaymentIntent, recorded once the order
 * exists (see {@link recordFirstInvoicePayment}).
 */
async function handlePaidSubscriptionSession(
	ctx: PluginContext,
	session: StripeCheckoutSession,
	orderDraftId: string,
	stripeSubscriptionId: string,
	options: { trial?: boolean } = {},
): Promise<Response> {
	let trial = options.trial === true;
	let order = await findOrderByPaymentIntent(ctx, stripeSubscriptionId);
	let duplicate = order !== null;
	if (!order) {
		const snapshot = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(orderDraftId));
		if (!snapshot) {
			ctx.log.error("No cart snapshot for subscription checkout.session.completed", {
				orderDraftId,
				sessionId: session.id,
			});
			return new Response(JSON.stringify({ error: "Missing draft snapshot" }), {
				status: 500,
				headers: { "Content-Type": "application/json" },
			});
		}
		assertDraftProvider(snapshot, "stripe");
		assertDraftReference(snapshot, session.id);
		const withDetails = cartWithSessionDetails(snapshot.cart, session);
		// Stripe reports a trial that collected a card as "paid" with an
		// amount of 0. Nothing paid for a cart that costs something is a
		// trial; a cart a coupon makes free costs 0 and stays as it is.
		trial = trial || (session.amount_total === 0 && (withDetails?.total.amount ?? 0) > 0);
		const cart = withDetails && trial ? trialCart(withDetails) : withDetails;
		if (!cart) {
			ctx.log.error("Stripe subscription session completed without any usable address", {
				sessionId: session.id,
				orderDraftId,
			});
			return new Response(JSON.stringify({ error: "Session missing address" }), {
				status: 500,
				headers: { "Content-Type": "application/json" },
			});
		}
		const amount = trial ? 0 : (session.amount_total ?? cart.total.amount);
		try {
			({ order, duplicate } = await createOrderFromPaymentIntent(ctx, {
				paymentIntent: {
					id: stripeSubscriptionId,
					amount,
					amount_received: amount,
					currency: (session.currency ?? cart.currency).toLowerCase(),
					status: "succeeded",
					...(session.customer ? { customer: session.customer } : {}),
					metadata: { orderDraftId, providerId: "stripe", checkoutReference: session.id },
				},
				cartSnapshot: cart,
				orderDraftId,
			}));
		} catch (err) {
			// A concurrent delivery may have stored the order: treat that as
			// idempotent success, like the payment-mode path below.
			const recovered = await findOrderByPaymentIntent(ctx, stripeSubscriptionId);
			if (!recovered) throw err;
			ctx.log.warn("Subscription checkout recovered existing order after error", {
				orderId: recovered.id,
				stripeSubscriptionId,
				error: err instanceof Error ? err.message : String(err),
			});
			order = recovered;
			duplicate = true;
		}
		if (!duplicate) {
			await ctx.kv.delete(draftKey(orderDraftId));
			try {
				await clearCart(ctx, cart.sessionId);
			} catch (err) {
				ctx.log.warn("Failed to clear cart after subscription checkout", {
					sessionId: cart.sessionId,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	if (!trial && session.amount_total !== 0) {
		order = await recordFirstInvoicePayment(ctx, order, session, stripeSubscriptionId);
		// A dispute on the first payment may have arrived before the order.
		await applyPendingDisputes(ctx, order);
	}

	// `customer.subscription.created` may have landed first. A failure here
	// must not fail the order: the payment is captured.
	try {
		const local = await findSubscription(ctx, stripeSubscriptionId);
		if (local) await linkFirstPeriodOrder(ctx, order, local);
	} catch (err) {
		ctx.log.error("Could not link the Stripe subscription to its first order", {
			orderId: order.id,
			stripeSubscriptionId,
			error: err instanceof Error ? err.message : String(err),
		});
	}

	return new Response(
		JSON.stringify({
			received: true,
			kind: "subscription",
			...(duplicate ? { duplicate: true } : {}),
			orderId: order.id,
			orderNumber: order.orderNumber,
			stripeSubscriptionId,
		}),
		{ status: 200, headers: { "Content-Type": "application/json" } },
	);
}

/**
 * `checkout.session.completed` — authoritative for hosted-mode orders.
 *
 * Merges the address Stripe collected onto our cart snapshot, then
 * drives the same `createOrderFromPaymentIntent` path used by the
 * embedded flow. The PI itself is fetched via the API (the event only
 * carries the id).
 *
 * A paid subscription-mode session creates the first-period order (see
 * {@link handlePaidSubscriptionSession}); the subscription row itself
 * comes from `customer.subscription.*` events.
 */
async function handleCheckoutSessionCompleted(
	ctx: PluginContext,
	session: StripeCheckoutSession,
): Promise<Response> {
	const orderDraftId = session.metadata?.orderDraftId;
	if (!orderDraftId) {
		ctx.log.warn("checkout.session.completed missing orderDraftId in metadata", {
			sessionId: session.id,
		});
		return new Response(JSON.stringify({ received: true, skipped: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	// Subscription mode: Stripe creates the Subscription object itself and
	// fires `customer.subscription.created`, in no guaranteed order with
	// this event. A paid session creates the first-period order so the
	// thank-you page can confirm it, like a payment-mode session; a free
	// trial (nothing to pay yet) creates an order for 0.
	if (
		session.mode === "subscription" &&
		session.subscription &&
		(session.payment_status === "paid" || session.payment_status === "no_payment_required")
	) {
		return handlePaidSubscriptionSession(ctx, session, orderDraftId, session.subscription, {
			trial: session.payment_status === "no_payment_required",
		});
	}

	// A subscription session that isn't paid yet (an async payment method
	// still settling) has no order. We do:
	//   - Link the Stripe Customer id to the local customer row so the
	//     sub-created webhook can find the customer (it queries by
	//     stripeCustomerId).
	//   - Clean up the checkout draft + any stock lock.
	if (session.mode === "subscription") {
		// A retry can arrive after the first delivery already cleared the draft.
		const draft = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(orderDraftId));
		if (draft) {
			assertDraftProvider(draft, "stripe");
			assertDraftReference(draft, session.id);
		}
		const email = session.customer_details?.email;
		const stripeCustomerId = session.customer;
		if (email && stripeCustomerId) {
			try {
				await linkStripeCustomer(ctx, email, stripeCustomerId);
			} catch (err) {
				ctx.log.warn("Failed to link Stripe customer id on subscription session", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
		// No order will clear the attempt here, and its cart is emptied below,
		// so the shopper's next Pay is a new purchase.
		if (draft) await clearAttempt(ctx, draft.cart.sessionId, orderDraftId);
		await ctx.kv.delete(draftKey(orderDraftId));
		const lock = await getLock(ctx, orderDraftId);
		if (lock) await deleteLock(ctx, orderDraftId);
		if (draft) {
			try {
				await clearCart(ctx, draft.cart.sessionId);
			} catch (err) {
				ctx.log.warn("Failed to clear cart after subscription checkout", {
					sessionId: draft.cart.sessionId,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
		return new Response(
			JSON.stringify({
				received: true,
				kind: "subscription",
				sessionId: session.id,
				stripeSubscriptionId: session.subscription,
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	}

	if (session.mode !== "payment") {
		return new Response(
			JSON.stringify({ received: true, skipped: true, reason: `mode=${session.mode}` }),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	}

	// Only create an order once Stripe reports the session as paid.
	// Async methods (bank debit, etc.) complete later via
	// checkout.session.async_payment_succeeded — ignore unpaid completed events.
	if (session.payment_status !== "paid") {
		ctx.log.info("checkout.session skipped — not paid yet", {
			sessionId: session.id,
			paymentStatus: session.payment_status,
		});
		return new Response(
			JSON.stringify({
				received: true,
				deferred: true,
				reason: `payment_status=${session.payment_status ?? "unknown"}`,
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	}

	if (!session.payment_intent) {
		ctx.log.warn("checkout.session.completed has no payment_intent", {
			sessionId: session.id,
		});
		return new Response(JSON.stringify({ received: true, skipped: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	// Idempotent on PI (same guard as payment_intent.succeeded).
	const existing = await findOrderByPaymentIntent(ctx, session.payment_intent);
	if (existing) {
		return new Response(JSON.stringify({ received: true, duplicate: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	const snapshot = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(orderDraftId));
	if (!snapshot) {
		ctx.log.error("No cart snapshot for checkout.session.completed", {
			orderDraftId,
			sessionId: session.id,
		});
		return new Response(JSON.stringify({ error: "Missing draft snapshot" }), {
			status: 500,
			headers: { "Content-Type": "application/json" },
		});
	}

	assertDraftProvider(snapshot, "stripe");
	assertDraftReference(snapshot, session.id);

	const cart = cartWithSessionDetails(snapshot.cart, session);
	if (!cart) {
		ctx.log.error("Stripe session completed without any usable address", {
			sessionId: session.id,
			orderDraftId,
		});
		return new Response(JSON.stringify({ error: "Session missing address" }), {
			status: 500,
			headers: { "Content-Type": "application/json" },
		});
	}

	// Retrieve the full PI so `createOrderFromPaymentIntent` has the
	// fields it reads (amount_received, latest_charge, status, etc.).
	const client = await loadStripeClient(ctx);
	if (!client) {
		return new Response(JSON.stringify({ error: "Stripe not configured" }), {
			status: 500,
			headers: { "Content-Type": "application/json" },
		});
	}
	let pi: Awaited<ReturnType<typeof retrievePaymentIntent>>;
	try {
		pi = await retrievePaymentIntent(ctx, session.payment_intent, client);
	} catch (err) {
		throw new RetryableWebhookError(
			`Could not retrieve PaymentIntent: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	let order: Order;
	let duplicate = false;
	try {
		({ order, duplicate } = await createOrderFromPaymentIntent(ctx, {
			paymentIntent: {
				...pi,
				metadata: {
					...pi.metadata,
					checkoutReference: session.id,
				},
			},
			cartSnapshot: cart,
			orderDraftId,
		}));
	} catch (err) {
		// If a concurrent delivery (or a partial prior attempt) already
		// persisted the order for this PI, treat as idempotent success
		// instead of 500 — Stripe will otherwise keep retrying.
		const recovered = await findOrderByPaymentIntent(ctx, pi.id);
		if (recovered) {
			ctx.log.warn("checkout.session.completed recovered existing order after error", {
				orderId: recovered.id,
				paymentIntentId: pi.id,
				error: err instanceof Error ? err.message : String(err),
			});
			return new Response(
				JSON.stringify({
					received: true,
					duplicate: true,
					recovered: true,
					orderId: recovered.id,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		}
		throw err;
	}
	await applyPendingDisputes(ctx, order);

	if (!duplicate) {
		await ctx.kv.delete(draftKey(orderDraftId));
		try {
			await clearCart(ctx, cart.sessionId);
		} catch (err) {
			ctx.log.warn("Failed to clear cart after hosted checkout", {
				sessionId: cart.sessionId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	return new Response(
		JSON.stringify({
			received: true,
			orderId: order.id,
			orderNumber: order.orderNumber,
		}),
		{ status: 200, headers: { "Content-Type": "application/json" } },
	);
}

/** `checkout.session.async_payment_failed` / `checkout.session.expired` */
async function handleCheckoutSessionTerminated(
	ctx: PluginContext,
	session: StripeCheckoutSession,
): Promise<Response> {
	const orderDraftId = session.metadata?.orderDraftId;
	await releaseCheckoutLock(ctx, orderDraftId, "stripe", session.id);
	// Nobody can pay this session any more. After a failed bank debit Stripe
	// still says complete and unpaid, as while one is on its way, so an
	// attempt left behind would refuse every later Pay.
	if (orderDraftId) {
		const draft = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(orderDraftId));
		if (draft) await clearAttempt(ctx, draft.cart.sessionId, orderDraftId);
	}
	return new Response(JSON.stringify({ received: true }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

async function handlePaymentIntentFailure(
	ctx: PluginContext,
	pi: StripePaymentIntent,
): Promise<Response> {
	// A hosted PaymentIntent event has no session reference. Checkout Session events own its lock.
	if (pi.metadata?.checkoutMode !== "hosted") {
		await releaseCheckoutLock(ctx, pi.metadata?.orderDraftId, "stripe", pi.id);
	}
	return new Response(JSON.stringify({ received: true }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

interface StripeCharge {
	id: string;
	payment_intent?: string;
	refunds?: { data: StripeRefund[] };
}

async function handleChargeRefunded(ctx: PluginContext, charge: StripeCharge): Promise<Response> {
	if (!charge.payment_intent) {
		return new Response(JSON.stringify({ received: true, skipped: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}
	const order = await findOrderByPaymentIntent(ctx, charge.payment_intent);
	if (!order) {
		ctx.log.warn("charge.refunded for unknown order", {
			chargeId: charge.id,
			piId: charge.payment_intent,
		});
		return new Response(JSON.stringify({ received: true, orphan: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}
	const refunds = charge.refunds?.data ?? [];
	for (const r of refunds) {
		await recordRefundFromWebhook(ctx, order, r);
	}
	return new Response(JSON.stringify({ received: true, refundsProcessed: refunds.length }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

export const EMDASH_BODY_CONSUMED_ERROR =
	'EmDash consumed the request body before DashCommerce could verify the webhook signature. Declare request: { body: "text" } on checkout/webhook (DashCommerce 0.5.1+) or apply the EmDash patch in @dashcommerce/core/patches/README.md.';

async function readWebhookPayload(routeCtx: RouteContext, req: Request): Promise<string> {
	const { input } = routeCtx;
	if (typeof input === "string") return input;
	if (input instanceof Uint8Array) return new TextDecoder().decode(input);
	// Direct unit tests invoke the handler without going through EmDash dispatch.
	if (!req.bodyUsed) return req.text();
	throw new Error(EMDASH_BODY_CONSUMED_ERROR);
}

function toCartAddress(addr: PaymentProviderAddress): Address {
	return {
		firstName: addr.firstName ?? "",
		lastName: addr.lastName ?? "",
		line1: addr.line1 ?? "",
		...(addr.line2 ? { line2: addr.line2 } : {}),
		city: addr.city ?? "",
		region: addr.region ?? "",
		postalCode: addr.postalCode ?? "",
		country: (addr.country ?? "").toUpperCase() as CountryCode,
		...(addr.phone ? { phone: addr.phone } : {}),
	};
}

/**
 * Record what the provider says it settled for a split payment. This is
 * informational: the order already exists, and a failure here must not make
 * the webhook retry (which would be answered as a duplicate). The provider's
 * account references are mapped to vendors when possible.
 */
async function recordProviderSplitSettlement(
	ctx: PluginContext,
	order: Order,
	event: Extract<NormalizedPaymentEvent, { type: "charge.succeeded" }>,
): Promise<void> {
	const settlement = event.splitSettlement;
	if (!settlement || settlement.allocations.length === 0) return;
	const currency = (settlement.currency ?? event.currency).toUpperCase() as CurrencyCode;
	const vendors = (await vendorsStore(ctx).query({ limit: 2000 })).items;
	const byReference = new Map<string, string>();
	for (const row of vendors) {
		const vendor = row.data as Vendor;
		const reference = vendor.paymentAccounts?.[event.providerId]?.accountReference;
		if (reference) byReference.set(reference, vendor.id);
	}
	const providerSplits: OrderProviderSplit = {
		providerId: event.providerId,
		allocations: settlement.allocations.map((allocation) => {
			const vendorId = byReference.get(allocation.accountReference);
			return {
				...(vendorId ? { vendorId } : {}),
				accountReference: allocation.accountReference,
				amount: money(currency, allocation.amountMinor),
			};
		}),
		...(typeof settlement.platformRemainderMinor === "number"
			? { platformRemainder: money(currency, settlement.platformRemainderMinor) }
			: {}),
		...(typeof settlement.providerFeeMinor === "number"
			? { providerFee: money(currency, settlement.providerFeeMinor) }
			: {}),
		capturedAt: new Date().toISOString(),
	};
	await ordersStore(ctx).put(order.id, {
		...order,
		providerSplits,
		updatedAt: new Date().toISOString(),
	});
}

/**
 * An order the return check created has no provider split yet (the status
 * lookup doesn't report one). The webhook that follows does, so record it
 * there; a duplicate is still answered as one.
 */
async function recordLateSplitSettlement(
	ctx: PluginContext,
	order: Order,
	event: Extract<NormalizedPaymentEvent, { type: "charge.succeeded" }>,
): Promise<void> {
	if (!event.splitSettlement || order.providerSplits || order.providerId !== event.providerId) return;
	try {
		await recordProviderSplitSettlement(ctx, order, event);
	} catch (err) {
		ctx.log.warn("Could not record the provider split settlement", {
			orderId: order.id,
			providerId: event.providerId,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

async function linkProviderOrderSubscription(
	ctx: PluginContext,
	order: Order,
	subscription: ProviderSubscriptionInfo | undefined,
): Promise<void> {
	const providerId = order.providerId;
	if (!providerId || order.subscriptionIds?.length) return;
	try {
		const item = (await loadOrderItems(ctx, order.id)).find((row) => row.subscriptionConfig);
		const config = item?.subscriptionConfig;
		if (!item || !config) {
			if (subscription) {
				ctx.log.warn("Subscription charge created an order with no subscription item", {
					orderId: order.id,
					providerId,
					providerSubscriptionId: subscription.providerSubscriptionId,
				});
			}
			return;
		}
		if (!subscription)
			throw new Error("Provider did not identify the subscription for this charge");

		const local =
			(await findProviderSubscription(ctx, providerId, subscription.providerSubscriptionId)) ??
			(await upsertProviderSubscription(ctx, {
				providerId,
				providerSubscriptionId: subscription.providerSubscriptionId,
				customerId: order.customerId,
				productId: item.productId,
				...(item.variantId ? { variantId: item.variantId } : {}),
				status: subscription.status ?? "active",
				currency: order.currency,
				unitAmount: item.unitPrice.amount,
				quantity: item.quantity,
				interval: config.interval,
				intervalCount: config.intervalCount,
				currentPeriodStart: subscription.currentPeriodStart ?? order.paidAt,
				currentPeriodEnd: subscription.currentPeriodEnd,
				trialEndsAt: subscription.trialEndsAt,
				cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
				canceledAt: subscription.canceledAt,
				// The provider's plan amount; the first payment otherwise.
				renewalAmount: subscription.amount ?? order.total.amount,
				...(subscription.providerSubscriptionRef
					? { providerSubscriptionRef: subscription.providerSubscriptionRef }
					: {}),
				...(subscription.providerSubscriptionToken
					? { providerSubscriptionToken: subscription.providerSubscriptionToken }
					: {}),
			}));
		// Subscription events that came before this first payment.
		await applyPendingProviderSubscriptionEvents(ctx, local);
		const store = ordersStore(ctx);
		const latest = await store.get(order.id);
		if (!latest) throw new Error(`Order ${order.id} is missing`);
		if (latest.subscriptionIds?.includes(local.id)) return;
		await store.put(order.id, {
			...latest,
			subscriptionIds: [...(latest.subscriptionIds ?? []), local.id],
			updatedAt: new Date().toISOString(),
		});
	} catch (err) {
		throw new RetryableWebhookError(`Could not link provider subscription to order ${order.id}`, {
			cause: err,
		});
	}
}

/** Links a card-check trial's subscription to its order (for the cron sweep too). */
export function linkTrialSubscription(ctx: PluginContext) {
	return (order: Order, info: ProviderSubscriptionInfo) =>
		linkProviderOrderSubscription(ctx, order, info);
}

/**
 * Start a card-check trial's subscription and refund its check (see
 * subscriptions/card-check). From a webhook, a trial that couldn't start
 * yet answers 500 so the provider redelivers; from the thank-you page it
 * doesn't, as the order exists and the webhook and the cron sweep retry.
 */
async function finishTrial(
	ctx: PluginContext,
	order: Order,
	provider: PaymentProvider,
	fromReturn: boolean,
): Promise<void> {
	const credentials = await loadPaymentProviderCredentials(ctx.kv, provider.id);
	if (!credentials) throw new RetryableWebhookError(`${provider.label} is not configured`);
	try {
		await finishCardCheckTrial(ctx, {
			order,
			provider,
			credentials,
			link: linkTrialSubscription(ctx),
		});
	} catch (err) {
		if (!(err instanceof TrialStartPending)) throw err;
		if (fromReturn) return;
		throw new RetryableWebhookError(err.message, { cause: err.cause });
	}
}

/** The longest free trial on a cart's subscription items, in days. */
function cartTrialDays(cart: CartState): number {
	return cart.items.reduce(
		(max, item) => Math.max(max, item.subscriptionConfig?.trialDays ?? 0),
		0,
	);
}

function duplicateChargeResponse(): Response {
	return Response.json({ received: true, duplicate: true });
}

/**
 * Settle a hosted payment that the thank-you page confirmed with the
 * provider through {@link verifyHostedCheckoutPayment}. It runs the
 * webhook's own charge handler, so the order, stock, emails and
 * subscription link match a webhook delivery. A webhook that arrives
 * later is answered as a duplicate.
 */
export async function settleVerifiedHostedPayment(
	ctx: PluginContext,
	payment: HostedCheckoutPaymentEvidence & { paymentReference: string },
	customerEmail: string | undefined,
): Promise<Response> {
	try {
		return await handleNormalizedChargeSucceeded(
			ctx,
			{
				type: "charge.succeeded",
				orderDraftId: payment.draftId,
				providerId: payment.providerId,
				providerEventId: `return:${payment.paymentReference}`,
				checkoutReference: payment.checkoutReference,
				paymentReference: payment.paymentReference,
				amount: payment.amountMinor,
				currency: payment.currency,
				customer: { email: customerEmail ?? "" },
				raw: { source: "hosted-return" },
			},
			{ fromReturn: true },
		);
	} catch (err) {
		// The webhook is creating this order right now; the next poll finds it.
		if (isOrderCreationInProgress(err)) return duplicateChargeResponse();
		throw err;
	}
}

async function handleNormalizedChargeSucceeded(
	ctx: PluginContext,
	event: Extract<NormalizedPaymentEvent, { type: "charge.succeeded" }>,
	options: { fromReturn?: boolean } = {},
): Promise<Response> {
	const fromReturn = options.fromReturn === true;
	let existing = await findOrderByPaymentIntent(ctx, event.paymentReference);
	if (
		existing &&
		(existing.providerId !== event.providerId ||
			existing.subscriptionIds?.length ||
			!(await loadOrderItems(ctx, existing.id)).some((item) => item.subscriptionConfig))
	) {
		await recordLateSplitSettlement(ctx, existing, event);
		return duplicateChargeResponse();
	}

	const provider = requirePaymentProvider(event.providerId);
	let amount = event.amount;
	let currency = event.currency;
	let paymentReference = event.paymentReference;
	let subscription = event.subscription;
	let checkoutReference = event.checkoutReference;
	let verifiedPayment:
		| Awaited<ReturnType<NonNullable<PaymentProvider["getPaymentStatus"]>>>
		| undefined;

	if (provider.getPaymentStatus) {
		const creds = await loadPaymentProviderCredentials(ctx.kv, provider.id);
		if (creds) {
			let live: Awaited<ReturnType<NonNullable<typeof provider.getPaymentStatus>>>;
			try {
				live = await provider.getPaymentStatus(ctx, event.paymentReference, creds);
			} catch (err) {
				const message = `Provider status check failed: ${err instanceof Error ? err.message : String(err)}`;
				throw event.orderDraftId
					? new ConfirmationFailure(message)
					: new RetryableWebhookError(message);
			}
			if (live.status !== "succeeded") {
				ctx.log.error("Provider retrieve did not confirm a succeeded payment", {
					providerId: provider.id,
					paymentReference: event.paymentReference,
					status: live.status,
					reason: live.reason,
				});
				throw event.orderDraftId
					? new ConfirmationFailure("Payment not succeeded at provider")
					: new RetryableWebhookError("Payment not succeeded at provider");
			}
			if (
				live.checkoutReference &&
				checkoutReference &&
				live.checkoutReference !== checkoutReference
			) {
				throw new ConfirmationFailure(
					"Provider verification returned a different checkout reference",
				);
			}
			checkoutReference = live.checkoutReference ?? checkoutReference;
			if (typeof live.amount === "number") amount = live.amount;
			if (live.currency) currency = live.currency;
			if (live.paymentReference) paymentReference = live.paymentReference;
			subscription = live.subscription ?? subscription;
			verifiedPayment = live;
		}
	}

	if (!existing && paymentReference !== event.paymentReference) {
		existing = await findOrderByPaymentIntent(ctx, paymentReference);
	}
	if (existing) {
		if (existing.providerId === provider.id) {
			if (cardCheckOf(existing)) await finishTrial(ctx, existing, provider, fromReturn);
			else await linkProviderOrderSubscription(ctx, existing, subscription);
		}
		return duplicateChargeResponse();
	}

	// A renewal has no checkout draft and must not create a second order.
	// Record it as a subscription invoice and extend the local period.
	if (subscription) {
		try {
			const existingSub = await findProviderSubscription(
				ctx,
				provider.id,
				subscription.providerSubscriptionId,
			);
			if (existingSub) {
				// Flutterwave creates its recurring plan from the recurring line total.
				// Require the verified charge to match that plan and the saved line.
				if (
					provider.id === "flutterwave" &&
					(verifiedPayment?.paymentReference !== event.paymentReference ||
						verifiedPayment?.subscription?.providerSubscriptionId !==
							existingSub.providerSubscriptionId ||
						(event.subscription !== undefined &&
							event.subscription.providerSubscriptionId !== existingSub.providerSubscriptionId) ||
						verifiedPayment?.amount !== existingSub.unitAmount.amount * existingSub.quantity ||
						verifiedPayment.currency?.toUpperCase() !== existingSub.currency.toUpperCase())
				) {
					throw new Error(
						"Flutterwave renewal did not match the original payment plan, amount and currency",
					);
				}
				// The provider may still report the subscription's old period on a
				// renewal charge. Extend from the local period, which is the last
				// period we recorded.
				const periodStart = existingSub.currentPeriodEnd;
				const periodEnd = addSubscriptionInterval(
					periodStart,
					existingSub.interval,
					existingSub.intervalCount,
				);
				const invoice = await recordProviderSubscriptionInvoice(ctx, {
					subscription: existingSub,
					providerId: provider.id,
					providerInvoiceId: paymentReference,
					amount,
					currency: currency.toUpperCase() as CurrencyCode,
					status: "paid",
					periodStart,
					periodEnd,
				});
				// Never throws: a failed email is logged, not retried by the provider.
				await sendSubscriptionRenewedEmail(ctx, invoice);
				return new Response(
					JSON.stringify({
						received: true,
						subscriptionId: existingSub.id,
						invoiceId: invoice.id,
						renewal: true,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
		} catch (err) {
			throw new RetryableWebhookError(`Could not record renewal ${paymentReference}`, {
				cause: err,
			});
		}
	}

	// A charge with no draft and no local subscription is not ours (for
	// example another payment on the same Flutterwave account). Acknowledge
	// it instead of returning 500 and making the provider retry.
	if (!event.orderDraftId) {
		ctx.log.info("Ignoring a charge with no checkout draft and no subscription", {
			providerId: provider.id,
			paymentReference: event.paymentReference,
		});
		return new Response(JSON.stringify({ received: true, ignored: "no_draft" }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	const snapshot = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(event.orderDraftId));
	if (!snapshot) {
		ctx.log.error("No cart snapshot for orderDraftId", {
			orderDraftId: event.orderDraftId,
			paymentReference: event.paymentReference,
		});
		return new Response(JSON.stringify({ error: "Missing draft snapshot" }), {
			status: 500,
			headers: { "Content-Type": "application/json" },
		});
	}
	assertDraftProvider(snapshot, event.providerId);
	if (checkoutReference) assertDraftReference(snapshot, checkoutReference);

	const billingAddr = event.billingAddress ? toCartAddress(event.billingAddress) : null;
	const shippingAddr = event.shippingAddress ? toCartAddress(event.shippingAddress) : null;
	const cart: CartState = {
		...snapshot.cart,
		...(!snapshot.cart.customerEmail && event.customer.email
			? { customerEmail: event.customer.email }
			: {}),
		...(shippingAddr ? { shippingAddress: shippingAddr } : {}),
		...(billingAddr
			? { billingAddress: billingAddr }
			: shippingAddr
				? { billingAddress: shippingAddr }
				: {}),
	};
	if (!cart.billingAddress || !cart.shippingAddress) {
		if (cart.billingAddress && !cart.shippingAddress) {
			cart.shippingAddress = cart.billingAddress;
		} else if (cart.shippingAddress && !cart.billingAddress) {
			cart.billingAddress = cart.shippingAddress;
		} else {
			return new Response(JSON.stringify({ error: "Session missing address" }), {
				status: 500,
				headers: { "Content-Type": "application/json" },
			});
		}
	}

	assertDraftReference(snapshot, checkoutReference ?? event.paymentReference);

	// A card-check trial: the shopper paid the check, not the first period.
	// The order is for 0 (as a Stripe trial's), and the check, which is
	// refunded, is kept on the order instead of counting as a payment.
	const cardCheck = snapshot.cardCheck;
	if (cardCheck) {
		if (amount !== cardCheck.amount || currency.toUpperCase() !== cart.currency.toUpperCase()) {
			ctx.log.error("Card check paid a different amount than checkout asked for", {
				orderDraftId: event.orderDraftId,
				paymentReference,
				expected: cardCheck.amount,
				received: amount,
				currency,
			});
			throw new ConfirmationFailure("Card check amount does not match the checkout");
		}
	}
	const trialDays = cardCheck ? cartTrialDays(cart) : 0;
	const orderCart = cardCheck ? trialCart(cart) : cart;
	const { order, duplicate } = await createOrderFromPaymentIntent(ctx, {
		...(cardCheck
			? {
					metadata: {
						cardCheck: newCardCheck({
							reference: paymentReference,
							amount,
							currency,
							trialDays,
						}),
					},
				}
			: {}),
		paymentIntent: {
			id: paymentReference,
			amount: cardCheck ? 0 : amount,
			amount_received: cardCheck ? 0 : amount,
			currency: currency.toLowerCase(),
			status: "succeeded",
			receipt_email: event.customer.email,
			metadata: {
				orderDraftId: event.orderDraftId,
				providerId: event.providerId,
				...(checkoutReference ? { checkoutReference } : {}),
			},
		},
		cartSnapshot: orderCart,
		orderDraftId: event.orderDraftId,
		...(snapshot.channel ? { channel: snapshot.channel } : {}),
		...(snapshot.soldBy ? { soldBy: snapshot.soldBy } : {}),
		...(snapshot.soldByName ? { soldByName: snapshot.soldByName } : {}),
		providerSplitRequested:
			snapshot.providerSplitRequested ??
			(provider.capabilities?.splits === true && snapshot.cart.items.some((item) => item.vendorId)),
	});
	await applyPendingDisputes(ctx, order);

	if (!duplicate) {
		await ctx.kv.delete(draftKey(event.orderDraftId));
		try {
			await clearCart(ctx, cart.sessionId);
		} catch (err) {
			ctx.log.warn("Failed to clear cart after order", {
				sessionId: cart.sessionId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
		if (event.splitSettlement) {
			try {
				await recordProviderSplitSettlement(ctx, order, event);
			} catch (err) {
				ctx.log.warn("Could not record the provider split settlement", {
					orderId: order.id,
					providerId: event.providerId,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	if (cardCheckOf(order)) {
		await finishTrial(ctx, order, provider, fromReturn);
	} else if (subscription || cart.items.some((item) => item.subscriptionConfig)) {
		await linkProviderOrderSubscription(ctx, order, subscription);
	}

	return new Response(
		JSON.stringify({ received: true, orderId: order.id, orderNumber: order.orderNumber }),
		{ status: 200, headers: { "Content-Type": "application/json" } },
	);
}

async function handleNormalizedChargeFailed(
	ctx: PluginContext,
	event: Extract<NormalizedPaymentEvent, { type: "charge.failed" }>,
): Promise<Response> {
	await releaseCheckoutLock(
		ctx,
		event.orderDraftId,
		event.providerId,
		event.checkoutReference ?? event.paymentReference,
	);
	return new Response(JSON.stringify({ received: true }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

/**
 * Stripe stores renewals under the invoice id, not the PaymentIntent a
 * dispute names, so ask Stripe which renewal the payment paid.
 */
function stripeSubscriptionPaymentResolver(ctx: PluginContext): SubscriptionPaymentResolver {
	return async (paymentIntentId) => {
		const client = await loadStripeClient(ctx);
		if (!client) return undefined;
		const paid = await subscriptionPaymentForIntent(ctx, paymentIntentId, client);
		if (paid?.kind !== "first-payment") return paid;
		// A subscription's checkout order is stored under the subscription id.
		return { kind: "first-payment", orderReference: paid.subscriptionId };
	};
}

async function handleDisputeEvent(
	ctx: PluginContext,
	provider: PaymentProvider,
	event: DisputeEvent,
): Promise<Response> {
	if (event.providerId !== provider.id) {
		return new Response(JSON.stringify({ error: "Dispute event from another provider" }), {
			status: 400,
			headers: { "Content-Type": "application/json" },
		});
	}
	const { outcome, alertFailed } = await applyDisputeUpdate(
		ctx,
		event,
		provider.id === "stripe" ? stripeSubscriptionPaymentResolver(ctx) : undefined,
	);
	// The dispute is recorded; only the admins' email failed. Ask the
	// provider to deliver the event again, which sends the alert.
	if (alertFailed) {
		throw new RetryableWebhookError("Dispute recorded, but the admins' alert email failed");
	}
	return new Response(
		JSON.stringify({
			received: true,
			dispute: outcome,
			...(outcome === "unknown" ? { orphan: true } : {}),
		}),
		{ status: 200, headers: { "Content-Type": "application/json" } },
	);
}

export const webhookRoutes = {
	"checkout/webhook": {
		public: true,
		methods: ["POST"],
		request: {
			body: "text",
			maxBytes: 8 * 1024 * 1024,
		},
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const req = routeCtx.request;
			let provider: PaymentProvider;
			let sigHeader: string | null;
			try {
				({ provider, signatureHeader: sigHeader } = await resolveWebhookProvider(
					ctx.kv,
					req.headers,
					req.url,
				));
			} catch (err) {
				return new Response(
					JSON.stringify({
						error: err instanceof Error ? err.message : "Unknown payment provider",
					}),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				);
			}
			if (!sigHeader) {
				const missing =
					provider.id === "stripe"
						? "Missing Stripe-Signature"
						: `Missing ${provider.id} signature header`;
				return new Response(JSON.stringify({ error: missing }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}

			const creds = await loadPaymentProviderCredentials(ctx.kv, provider.id);
			const secret = creds?.webhookSecret;
			if (!secret) {
				return new Response(JSON.stringify({ error: "Webhook secret not configured" }), {
					status: 500,
					headers: { "Content-Type": "application/json" },
				});
			}

			let payload: string;
			try {
				payload = await readWebhookPayload(routeCtx, req);
			} catch (err) {
				const message = err instanceof Error ? err.message : EMDASH_BODY_CONSUMED_ERROR;
				ctx.log.error(message);
				return new Response(JSON.stringify({ error: message }), {
					status: 500,
					headers: { "Content-Type": "application/json" },
				});
			}
			const verify = (withSecret: string) =>
				provider.verifyWebhook({
					rawBody: payload,
					signatureHeader: sigHeader,
					secret: withSecret,
					headers: req.headers,
					credentials: creds,
				});
			let verified = await verify(secret);
			// A Stripe "Connected accounts" destination (vendors' account.updated
			// and payout.*) signs with its own secret.
			const connectSecret =
				!verified.ok && provider.id === "stripe"
					? await ctx.kv.get<string>("settings:stripeConnectWebhookSecret")
					: null;
			const viaConnectSecret = !!connectSecret;
			if (connectSecret) verified = await verify(connectSecret);
			if (!verified.ok) {
				ctx.log.warn("Webhook signature invalid", {
					providerId: provider.id,
					reason: verified.reason,
				});
				return new Response(JSON.stringify({ error: `Invalid signature: ${verified.reason}` }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}

			// Vendors can cause events on their own connected accounts, so the
			// Connect secret vouches only for an account's own status and payouts.
			if (verified.ok && viaConnectSecret && !isOwnConnectedAccountEvent(payload)) {
				ctx.log.warn("Ignored a Connect-signed event outside account.updated / payout.*");
				return new Response(JSON.stringify({ received: true, ignored: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			const normalized = provider.parseWebhookEvent(payload);
			if ("providerId" in normalized && normalized.providerId !== provider.id) {
				const kind = normalized.type === "refund.updated" ? "Refund" : "Payment";
				return new Response(JSON.stringify({ error: `${kind} event from another provider` }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (
				provider.id === "stripe" &&
				normalized.type === "unhandled" &&
				normalized.providerEventType === "unparseable"
			) {
				return new Response(JSON.stringify({ error: "Invalid JSON" }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}

			const providerEventId = normalized.providerEventId;
			const eventTypeForDedup =
				normalized.type === "unhandled" ? normalized.providerEventType : normalized.type;

			// Event-id-level idempotency: duplicate deliveries short-circuit
			// before any handler runs. Downstream resource-level dedup
			// (stripePaymentIntentId, stripeRefundId, …) still protects
			// against out-of-order deliveries for different events against
			// the same resource. `providerEventId` is Stripe `event.id`.
			let dedupRowId: string | null = null;
			if (providerEventId) {
				dedupRowId = await recordStripeEvent(ctx, providerEventId, eventTypeForDedup, provider.id);
				if (!dedupRowId) {
					return new Response(JSON.stringify({ received: true, duplicate: true }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
			}

			if (provider.id !== "stripe") {
				try {
					if (normalized.type === "charge.succeeded") {
						return await handleNormalizedChargeSucceeded(ctx, normalized);
					}
					if (normalized.type === "charge.failed") {
						return await handleNormalizedChargeFailed(ctx, normalized);
					}
					if (normalized.type === "subscription.updated") {
						if (normalized.providerId !== provider.id) {
							return new Response(
								JSON.stringify({ error: "Subscription event from another provider" }),
								{ status: 400, headers: { "Content-Type": "application/json" } },
							);
						}
						const sub = await findSubscriptionForEvent(ctx, normalized);
						if (!sub) {
							// Kept for when the first payment creates it; still 200,
							// as the subscription may be another app's.
							const held = await holdProviderSubscriptionEvent(ctx, normalized);
							return new Response(
								JSON.stringify({ received: true, orphan: true, ...(held ? { held } : {}) }),
								{ status: 200, headers: { "Content-Type": "application/json" } },
							);
						}
						try {
							await applyProviderSubscriptionEvent(ctx, sub, normalized);
						} catch (err) {
							throw new RetryableWebhookError(`Could not update subscription ${sub.id}`, {
								cause: err,
							});
						}
						return new Response(JSON.stringify({ received: true, subscriptionId: sub.id }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					if (normalized.type === "refund.updated") {
						if (
							await applyCardCheckRefundUpdate(ctx, {
								providerId: provider.id,
								providerRefundId: normalized.providerRefundId,
								status: normalized.status,
							})
						) {
							return new Response(JSON.stringify({ received: true, cardCheck: true }), {
								status: 200,
								headers: { "Content-Type": "application/json" },
							});
						}
						const outcome = await applyProviderRefundUpdate(ctx, {
							providerId: provider.id,
							providerRefundId: normalized.providerRefundId,
							status: normalized.status,
						});
						return new Response(
							JSON.stringify({
								received: true,
								refund: outcome,
								...(outcome === "unknown" ? { orphan: true } : {}),
							}),
							{ status: 200, headers: { "Content-Type": "application/json" } },
						);
					}
					if (normalized.type === "dispute.updated") {
						return await handleDisputeEvent(ctx, provider, normalized);
					}
					return new Response(
						JSON.stringify({
							received: true,
							type: normalized.providerEventType,
							skipped: true,
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				} catch (err) {
					if (isOrderCreationInProgress(err)) {
						// The thank-you page's return check is creating this order right
						// now. Ask the provider to retry: by then the order exists and the
						// retry is answered as a duplicate. If that check fails, the retry
						// creates the order.
						await releaseEventRecord(ctx, dedupRowId, new RetryableWebhookError(err.message));
						ctx.log.info("Another caller is creating this order; asking the provider to retry", {
							providerId: provider.id,
							paymentReference: err.paymentReference,
						});
						return new Response(JSON.stringify({ error: err.message, retry: true }), {
							status: 409,
							headers: { "Content-Type": "application/json" },
						});
					}
					await releaseEventRecord(ctx, dedupRowId, err);
					ctx.log.error("Webhook handler error", {
						providerId: provider.id,
						error: err instanceof Error ? err.message : String(err),
						...(err instanceof RetryableWebhookError && err.cause instanceof Error
							? { cause: err.cause.message }
							: {}),
					});
					return new Response(
						JSON.stringify({
							error: err instanceof Error ? err.message : "Webhook handler failed",
						}),
						{ status: 500, headers: { "Content-Type": "application/json" } },
					);
				}
			}

			let event: {
				id: string;
				type: string;
				created?: number;
				data: { object: unknown };
			};
			try {
				event = JSON.parse(payload);
			} catch {
				return new Response(JSON.stringify({ error: "Invalid JSON" }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}

			try {
				switch (event.type) {
					case "payment_intent.succeeded":
						return await handlePaymentIntentSucceeded(
							ctx,
							event.data.object as StripePaymentIntent,
						);
					case "payment_intent.payment_failed":
					case "payment_intent.canceled":
						return await handlePaymentIntentFailure(ctx, event.data.object as StripePaymentIntent);
					case "checkout.session.completed":
					case "checkout.session.async_payment_succeeded":
						return await handleCheckoutSessionCompleted(
							ctx,
							event.data.object as StripeCheckoutSession,
						);
					case "checkout.session.async_payment_failed":
					case "checkout.session.expired":
						return await handleCheckoutSessionTerminated(
							ctx,
							event.data.object as StripeCheckoutSession,
						);
					case "charge.refunded":
						return await handleChargeRefunded(ctx, event.data.object as StripeCharge);
					case "refund.created":
					case "refund.updated":
					case "refund.failed": {
						try {
							const recorded = await recordStripeInvoiceRefund(
								ctx,
								event.data.object as StripeRefund,
								event.id,
								event.created ?? 0,
							);
							return Response.json({ received: true, subscriptionInvoiceRefund: recorded });
						} catch (err) {
							throw new ConfirmationFailure(
								`Could not record subscription invoice refund: ${err instanceof Error ? err.message : String(err)}`,
							);
						}
					}
					case "charge.dispute.created":
					case "charge.dispute.updated":
					case "charge.dispute.closed":
						if (normalized.type === "dispute.updated") {
							return await handleDisputeEvent(ctx, provider, normalized);
						}
						return new Response(
							JSON.stringify({ received: true, type: event.type, skipped: true }),
							{ status: 200, headers: { "Content-Type": "application/json" } },
						);
					case "customer.subscription.created":
					case "customer.subscription.updated":
					case "customer.subscription.resumed":
					case "customer.subscription.paused": {
						const stripeSub = event.data.object as StripeSubscription;
						const local = await upsertFromStripe(ctx, stripeSub);
						// A first-period order created before this event (see
						// handlePaidSubscriptionSession) is keyed on the subscription id.
						const firstOrder = await findOrderByPaymentIntent(ctx, stripeSub.id);
						if (firstOrder) await linkFirstPeriodOrder(ctx, firstOrder, local);
						return new Response(JSON.stringify({ received: true }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					case "customer.subscription.deleted": {
						const sub = event.data.object as StripeSubscription;
						const local = await findSubscription(ctx, sub.id);
						if (local) {
							await subsStore(ctx).put(local.id, {
								...local,
								status: "canceled",
								canceledAt: new Date().toISOString(),
								updatedAt: new Date().toISOString(),
							});
						}
						return new Response(JSON.stringify({ received: true }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					case "invoice.payment_succeeded":
					case "invoice.paid": {
						const stripeInvoice = event.data.object as StripeInvoice;
						if (
							stripeInvoice.status === "paid" &&
							stripeInvoice.billing_reason === "subscription_cycle" &&
							!stripeInvoice.payment_intent
						) {
							const client = await loadStripeClient(ctx);
							if (!client)
								throw new ConfirmationFailure(
									"Stripe credentials are required to link the renewal invoice payment",
								);
							try {
								stripeInvoice.payment_intent = await invoicePaymentIntentId(
									ctx,
									stripeInvoice.id,
									client,
								);
							} catch (error) {
								throw new ConfirmationFailure(
									`Could not resolve renewal invoice payment: ${error instanceof Error ? error.message : String(error)}`,
								);
							}
							if (!stripeInvoice.payment_intent)
								ctx.log.warn("Paid renewal invoice has no PaymentIntent", {
									invoiceId: stripeInvoice.id,
								});
						}
						const invoiceRecord = await upsertInvoiceFromStripe(ctx, stripeInvoice);
						// Renewal email on cycle invoices only. The initial
						// period is covered by the order receipt issued at
						// checkout, so we skip `subscription_create` /
						// `subscription` to avoid a duplicate on the very
						// first paid period.
						if (invoiceRecord && stripeInvoice.billing_reason === "subscription_cycle") {
							await sendSubscriptionRenewedEmail(ctx, invoiceRecord);
						}
						return new Response(JSON.stringify({ received: true }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					case "invoice.payment_failed":
						await handleInvoicePaymentFailed(ctx, event.data.object as StripeInvoice);
						return new Response(JSON.stringify({ received: true }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					case "account.updated": {
						const account = event.data.object as StripeAccount;
						const previous = await findVendorByStripeAccountId(ctx, account.id);
						const wasActive =
							previous?.onboardingStatus === "active" && previous.chargesEnabled === true;
						const vendor = await upsertVendorFromStripeAccount(ctx, account);
						// Activation edge: chargesEnabled flipped false→true.
						// Email is idempotent via a KV marker inside the send
						// helper, so even webhook retries won't dupe.
						if (vendor && !wasActive && vendor.chargesEnabled) {
							await sendVendorActivated(ctx, vendor, ctx.url("/vendor/dashboard"));
						}
						return new Response(JSON.stringify({ received: true }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					case "payout.paid":
					case "payout.failed":
					case "payout.canceled":
					case "payout.updated": {
						const payout = event.data.object as StripePayout;
						const acctRaw = (event as unknown as { account?: string }).account;
						if (!acctRaw) {
							ctx.log.warn("payout.* missing event.account field", {
								payoutId: payout.id,
							});
							return new Response(JSON.stringify({ received: true, skipped: true }), {
								status: 200,
								headers: { "Content-Type": "application/json" },
							});
						}
						const payoutRecord = await recordPayoutFromStripe(ctx, acctRaw, payout);
						if (payoutRecord && event.type === "payout.paid") {
							const vendor = await findVendorByStripeAccountId(ctx, acctRaw);
							if (vendor) {
								await sendVendorPayout(ctx, vendor, payoutRecord, ctx.url("/vendor/dashboard"));
							}
						}
						return new Response(JSON.stringify({ received: true }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					default:
						return new Response(
							JSON.stringify({ received: true, type: event.type, skipped: true }),
							{ status: 200, headers: { "Content-Type": "application/json" } },
						);
				}
			} catch (err) {
				await releaseEventRecord(ctx, dedupRowId, err);
				ctx.log.error("Stripe webhook handler error", {
					type: event.type,
					error: err instanceof Error ? err.message : String(err),
				});
				return new Response(
					JSON.stringify({
						error: err instanceof Error ? err.message : "Webhook handler failed",
					}),
					{ status: 500, headers: { "Content-Type": "application/json" } },
				);
			}
		},
	},
};

/**
 * Load the matching subscription + customer for a `SubscriptionInvoice`
 * and dispatch the renewal email. Quiet-fails when either record is
 * missing — the invoice is already persisted and Stripe has been 200'd,
 * so a send miss is recoverable.
 */
/** Set once a renewal email has gone out, so a replayed webhook sends none. */
const renewalEmailSentKey = (invoiceId: string) => `state:renewalEmailSent:${invoiceId}`;

/**
 * The renewal email, for Stripe and for providers. Its Manage button opens
 * the subscription's own page with a signed link, which works whatever the
 * provider and whether or not the shop has customer accounts.
 */
async function sendSubscriptionRenewedEmail(
	ctx: PluginContext,
	invoice: import("../types").SubscriptionInvoice,
): Promise<void> {
	try {
		if (!ctx.email) return;
		if (await ctx.kv.get(renewalEmailSentKey(invoice.id))) return;
		const sub = await subsStore(ctx).get(invoice.subscriptionId);
		if (!sub) return;
		const customerRow = await (
			ctx.storage as unknown as {
				customers: { get(id: string): Promise<Customer | null> };
			}
		).customers.get((sub as import("../types").Subscription).customerId);
		if (!customerRow?.email) return;
		await sendSubscriptionRenewed(ctx, {
			customer: { ...customerRow, id: customerRow.id },
			subscription: sub as import("../types").Subscription,
			invoice,
			siteName: ctx.site.name,
			portalUrl: await subscriptionManageUrl(ctx, sub as import("../types").Subscription),
		});
		await ctx.kv.set(renewalEmailSentKey(invoice.id), new Date().toISOString());
	} catch (err) {
		ctx.log.warn("subscription-renewed email skipped", {
			invoiceId: invoice.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
