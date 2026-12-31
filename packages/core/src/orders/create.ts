/**
 * Create an Order from a paid PaymentIntent — idempotent.
 *
 * Called by `routes/webhook.ts` on `payment_intent.succeeded`. Idempotency
 * is enforced by the `orders.uniqueIndexes: ["stripePaymentIntentId"]` —
 * on a duplicate webhook we short-circuit and return the existing order.
 *
 * Sequence:
 *   1. Look up existing order by stripePaymentIntentId — return if found.
 *   2. Upsert customer by email.
 *   3. Generate sequential orderNumber via a KV counter.
 *   4. `putMany` order + items.
 *   5. Decrement stock for each item (+ ledger).
 *   6. Increment coupon usage counts.
 *   7. Release stock lock.
 *   8. Send receipt email (swallow errors).
 *   9. Email each vendor their part of the order (swallow errors).
 *
 * Subscription + download-grant flows from phases 7/8 are hook points —
 * their absence does not block the order path.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { clearAttempt } from "../cart/attempt";
import { recalculate } from "../cart/calculate";
import { releaseLock } from "../cart/lock";
import { type IssuedGrant, issueGrantsForOrder } from "../downloads/grant";
import { OversoldError, decrementForOrderItem } from "../inventory/decrement";
import { money, zero } from "../money";
import { tableTaxResolver } from "../tax/calculate";
import type { StripePaymentIntent } from "../stripe/payment-intents";
import type {
	CartState,
	Coupon,
	CouponUsage,
	CurrencyCode,
	Customer,
	Order,
	OrderItem,
	Refund,
} from "../types";
import { randomId } from "../util/ids";
import { isUniqueViolation } from "../util/storage";
import { updateKv } from "../util/versioned-kv";
import { emitOrderPaid } from "./integration-events";
import { orderItemFromStorage, orderItemToStorage } from "./order-item-storage";
import { PAY_ON_DELIVERY } from "./pay-on-delivery";
import { sendVendorOrders } from "../emails";
import { sendOrderReceipt } from "./receipt";
import { reconcilePaymentAmount } from "./reconcile";

type OrdersStore = StorageCollection<Order>;
type OrderItemsStore = StorageCollection<OrderItem>;
type CustomersStore = StorageCollection<Customer>;
type CouponsStore = StorageCollection<Coupon>;
type CouponUsageStore = StorageCollection<CouponUsage>;
type RefundsStore = StorageCollection<Refund>;

export function ordersStore(ctx: PluginContext): OrdersStore {
	return (ctx.storage as unknown as { orders: OrdersStore }).orders;
}
function orderItemsStore(ctx: PluginContext): OrderItemsStore {
	return (ctx.storage as unknown as { order_items: OrderItemsStore }).order_items;
}
function customersStore(ctx: PluginContext): CustomersStore {
	return (ctx.storage as unknown as { customers: CustomersStore }).customers;
}
function couponsStore(ctx: PluginContext): CouponsStore {
	return (ctx.storage as unknown as { coupons: CouponsStore }).coupons;
}
function couponUsageStore(ctx: PluginContext): CouponUsageStore {
	return (ctx.storage as unknown as { coupon_usage: CouponUsageStore }).coupon_usage;
}
export function refundsStore(ctx: PluginContext): RefundsStore {
	return (ctx.storage as unknown as { refunds: RefundsStore }).refunds;
}

const ORDER_NUMBER_COUNTER_KEY = "state:orderNumberCounter";
const ORDER_NUMBER_PREFIX = "state:orderNumberPrefix";

/**
 * Bump the order-number counter and return the next candidate.
 *
 * This is a READ-THEN-WRITE pattern against KV, which can race under
 * concurrent webhook deliveries. We mitigate two ways:
 *   1. `orderNumber` is unique-indexed on the `orders` storage
 *      collection — the final `put` rejects duplicates.
 *   2. Callers wrap this in `withUniqueOrderNumber` below, which
 *      retries on conflict by re-bumping the counter.
 *
 * The on-conflict retry will eventually converge even with many
 * concurrent callers: each losing `put` re-bumps and tries again,
 * so the next candidate is always ≥ (latest-persisted + 1).
 */
async function nextOrderNumber(ctx: PluginContext): Promise<string> {
	const prefix = (await ctx.kv.get<string>(ORDER_NUMBER_PREFIX)) ?? "";
	const current = (await ctx.kv.get<number>(ORDER_NUMBER_COUNTER_KEY)) ?? 1000;
	const next = current + 1;
	await ctx.kv.set(ORDER_NUMBER_COUNTER_KEY, next);
	return `${prefix}${next}`;
}

/** Error thrown by a storage `put` when a unique index is violated. */
/**
 * Persist an order, retrying with a freshly-generated orderNumber on
 * unique-index conflict. Max 8 retries is plenty — conflict storms
 * converge within log-n rounds.
 */
async function putOrderWithUniqueNumber(ctx: PluginContext, order: Order): Promise<Order> {
	let candidate = order;
	const MAX_RETRIES = 8;
	for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
		try {
			await ordersStore(ctx).put(candidate.id, candidate);
			return candidate;
		} catch (err) {
			if (!isUniqueViolation(err) || attempt === MAX_RETRIES - 1) {
				throw err;
			}
			const fresh = await nextOrderNumber(ctx);
			ctx.log.info("orderNumber collision, retrying", {
				orderId: candidate.id,
				previousOrderNumber: candidate.orderNumber,
				nextOrderNumber: fresh,
				attempt: attempt + 1,
			});
			candidate = { ...candidate, orderNumber: fresh };
		}
	}
	// Unreachable — the loop either returns or throws, but the compiler
	// can't prove it because the final iteration re-throws inside catch.
	throw new Error("putOrderWithUniqueNumber: exhausted retries");
}

async function findOrderByPaymentIntent(
	ctx: PluginContext,
	paymentIntentId: string,
): Promise<Order | null> {
	const result = await ordersStore(ctx).query({
		where: { stripePaymentIntentId: paymentIntentId },
		limit: 1,
	});
	const row = result.items[0];
	if (!row) return null;
	return { ...(row.data as Order), id: row.id };
}

async function upsertCustomer(
	ctx: PluginContext,
	input: {
		email: string;
		firstName?: string;
		lastName?: string;
		phone?: string;
		currency: CurrencyCode;
		orderTotalMinor: number;
		stripeCustomerId?: string;
	},
): Promise<Customer> {
	const existingResult = await customersStore(ctx).query({
		where: { email: input.email },
		limit: 1,
	});
	const existingRow = existingResult.items[0];
	const now = new Date().toISOString();

	if (existingRow) {
		const prev = { ...(existingRow.data as Customer), id: existingRow.id };
		const updated: Customer = {
			...prev,
			firstName: prev.firstName ?? input.firstName,
			lastName: prev.lastName ?? input.lastName,
			phone: prev.phone ?? input.phone,
			stripeCustomerId: prev.stripeCustomerId ?? input.stripeCustomerId,
			ordersCount: prev.ordersCount + 1,
			totalSpent: {
				...prev.totalSpent,
				[input.currency]: (prev.totalSpent[input.currency] ?? 0) + input.orderTotalMinor,
			},
			updatedAt: now,
		};
		await customersStore(ctx).put(updated.id, updated);
		return updated;
	}

	const fresh: Customer = {
		id: randomId(),
		email: input.email,
		...(input.firstName ? { firstName: input.firstName } : {}),
		...(input.lastName ? { lastName: input.lastName } : {}),
		...(input.phone ? { phone: input.phone } : {}),
		...(input.stripeCustomerId ? { stripeCustomerId: input.stripeCustomerId } : {}),
		ordersCount: 1,
		totalSpent: { [input.currency]: input.orderTotalMinor },
		acceptsMarketing: false,
		createdAt: now,
		updatedAt: now,
	};
	await customersStore(ctx).put(fresh.id, fresh);
	return fresh;
}

/**
 * Record coupon usage atomically per (couponCode, orderId).
 *
 * Earlier implementations did `get(coupon) → put(usageCount + 1)`
 * followed by a usage-row insert. Two concurrent webhook deliveries
 * for two orders using the same coupon could both read
 * `usageCount = usageLimit - 1`, both write `usageLimit`, and both
 * succeed — exceeding the merchant's configured cap without any
 * error signal.
 *
 * The fix: make the `coupon_usage` row the source of truth. It carries
 * a synthetic `dedupKey = "${couponCode}:${orderId}"` that is unique-
 * indexed. The ordered writes below are:
 *   1. `put(usage)` — fails with a unique-violation if this order
 *      already consumed this coupon (webhook retry case).
 *   2. Only on first write, refresh the denormalized `coupon.usageCount`
 *      from `count({ couponCode })`. Uses the authoritative source.
 *
 * The cap check is performed at cart-apply time in `validateCoupon`.
 * That check can still race (two customers on two sessions both pass
 * under the wire at the last unit), but the merchant-facing damage is
 * bounded by the narrow webhook-retry window rather than unbounded.
 */
async function incrementCouponUsage(
	ctx: PluginContext,
	cart: CartState,
	orderId: string,
	customerId: string,
): Promise<void> {
	for (const applied of cart.coupons) {
		const couponResult = await couponsStore(ctx).query({
			where: { code: applied.code.toUpperCase() },
			limit: 1,
		});
		const row = couponResult.items[0];
		if (!row) continue;
		const prev = { ...(row.data as Coupon), id: row.id };
		const dedupKey = `${prev.code}:${orderId}`;
		const usage: CouponUsage = {
			id: randomId(),
			dedupKey,
			couponCode: prev.code,
			customerId,
			orderId,
			discountAmount: applied.discountAmount,
			createdAt: new Date().toISOString(),
		};
		try {
			await couponUsageStore(ctx).put(usage.id, usage);
		} catch (err) {
			if (isUniqueViolation(err)) {
				// Already recorded for this order — webhook retry. No further work.
				continue;
			}
			throw err;
		}
		// Refresh denormalized counter from the authoritative count.
		const count = await couponUsageStore(ctx).count({
			couponCode: prev.code,
		});
		await couponsStore(ctx).put(prev.id, {
			...prev,
			usageCount: count,
			updatedAt: new Date().toISOString(),
		});
	}
}

/**
 * The customer of a counter sale where staff gave no customer email. The
 * order needs a customer; this keeps such sales off the seller's own
 * record. `.invalid` can never be delivered to, and no receipt is sent.
 */
export const WALK_IN_CUSTOMER_EMAIL = "walk-in@counter.invalid";

export interface CreateOrderInput {
	paymentIntent: StripePaymentIntent;
	cartSnapshot: CartState;
	orderDraftId: string;
	/** Set for a counter sale; unset means the online shop. */
	channel?: "in_person";
	/** EmDash user id of the staff member who made a counter sale. */
	soldBy?: string;
	/** That staff member's name, or email when they have no name. */
	soldByName?: string;
	providerSplitRequested?: boolean;
	/** Extra order metadata (a card-check trial's `cardCheck`). */
	metadata?: Record<string, unknown>;
}

/**
 * Another caller is creating the order for this payment right now (the
 * webhook and the thank-you page's return check can confirm the same
 * payment at once). Nothing has been written; treat it as a duplicate and
 * look for the order again later.
 */
export class OrderCreationInProgress extends Error {
	constructor(readonly paymentReference: string) {
		super(`An order for payment ${paymentReference} is already being created`);
		this.name = "OrderCreationInProgress";
	}
}

export function isOrderCreationInProgress(err: unknown): err is OrderCreationInProgress {
	return err instanceof Error && err.name === "OrderCreationInProgress";
}

type ClaimStore = StorageCollection<{
	id: string;
	stripeEventId: string;
	type: string;
	createdAt: string;
}>;

/** A claim older than this is from a caller that died mid-way; take it over. */
const CLAIM_STALE_MS = 2 * 60 * 1000;

/**
 * Claim the right to create the order for one payment, before any side
 * effect (customer, order number, stock, email). The claim is a row in the
 * webhook dedup log, whose unique index makes the claim atomic. Returns the
 * row id, or `null` when another caller holds a fresh claim.
 */
async function claimOrderCreation(
	ctx: PluginContext,
	paymentReference: string,
): Promise<string | null> {
	const store = (ctx.storage as unknown as { stripe_events: ClaimStore }).stripe_events;
	const key = `order-create:${paymentReference}`;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const id = randomId();
		try {
			await store.put(id, {
				id,
				stripeEventId: key,
				type: "order-create",
				createdAt: new Date().toISOString(),
			});
			return id;
		} catch (err) {
			if (!isUniqueViolation(err)) throw err;
		}
		const held = (await store.query({ where: { stripeEventId: key }, limit: 1 })).items[0];
		if (!held) continue;
		if (Date.now() - Date.parse(held.data.createdAt) < CLAIM_STALE_MS) return null;
		await store.delete(held.id);
	}
	return null;
}

async function releaseOrderClaim(ctx: PluginContext, claimId: string): Promise<void> {
	try {
		await (ctx.storage as unknown as { stripe_events: ClaimStore }).stripe_events.delete(claimId);
	} catch (err) {
		ctx.log.error("Could not release the order-creation claim", {
			claimId,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

/**
 * Settle the tax inside a cart priced under the shop's inclusive setting. The
 * address may only be known now (hosted checkout collects it at the gateway),
 * and may differ from the one the shopper started with. The tax is worked out
 * from the final address with the policy frozen into the draft, so later changes
 * to settings or the tax table cannot move it. The charge never moves: if the
 * total would differ, or the draft carries no frozen policy (an older draft),
 * the cart is kept as it was quoted. The frozen table never reaches the order.
 */
function settleIncludedTax(cart: CartState): CartState {
	const details = cart.inclusiveTax;
	if (details?.source !== "store") return cart;
	const { frozen, ...kept } = details;
	const plain: CartState = { ...cart, inclusiveTax: kept };
	if (!frozen) return plain;
	const priced = recalculate(plain, {
		taxMode: frozen.mode,
		flatTaxPercent: frozen.flatPercent,
		taxAppliesToShipping: frozen.freightAll,
		pricesIncludeTax: true,
		...(frozen.mode === "table" ? { taxResolver: tableTaxResolver(frozen.rates) } : {}),
	});
	if (priced.total.amount !== cart.total.amount || !priced.inclusiveTax) return plain;
	return {
		...plain,
		taxLines: priced.taxLines,
		taxTotal: priced.taxTotal,
		inclusiveTax: priced.inclusiveTax,
	};
}

export async function createOrderFromPaymentIntent(
	ctx: PluginContext,
	input: CreateOrderInput,
): Promise<{ order: Order; duplicate: boolean }> {
	const { paymentIntent: pi } = input;

	// (1) Idempotency check.
	const existing = await findOrderByPaymentIntent(ctx, pi.id);
	if (existing) {
		ctx.log.info("Order already exists for PaymentIntent; returning existing", {
			orderId: existing.id,
			paymentIntentId: pi.id,
		});
		await emitOrderPaid(ctx, existing);
		return { order: existing, duplicate: true };
	}

	if (pi.status !== "succeeded") {
		throw new Error(`PaymentIntent ${pi.id} status is "${pi.status}"; expected "succeeded".`);
	}

	const claimId = await claimOrderCreation(ctx, pi.id);
	if (!claimId) {
		const created = await findOrderByPaymentIntent(ctx, pi.id);
		if (created) return { order: created, duplicate: true };
		throw new OrderCreationInProgress(pi.id);
	}
	try {
		return await createClaimedOrder(ctx, input);
	} catch (err) {
		// Let a retry try again; the order was not created.
		await releaseOrderClaim(ctx, claimId);
		throw err;
	}
}

/** The last order paid from one cart session. */
interface CartPaidRecord {
	orderId: string;
	paidAt: string;
	/** The payment that made the order, so a retried webhook knows its own record. */
	paymentRef?: string;
}

function cartPaidKey(sessionId: string): string {
	return `cart-paid:${sessionId}`;
}

/**
 * Records this order as the last one paid from its cart session, unless the
 * payment duplicates another: an order from the same session that was paid
 * after this checkout attempt started. That happens when an earlier attempt
 * (say a slow M-PESA prompt) is paid after the shopper pressed Pay again and
 * paid. Then the record is left on that order and returned. A counter sale's
 * session is its retry chain, so the same holds for a late payment on an
 * attempt the seller retried. Drafts from before attempts were timed carry
 * no start time and are never flagged. Check and write are one compare-and-set where EmDash has
 * it, so of two payments landing together only one passes.
 */
async function claimCartPaid(
	ctx: PluginContext,
	cart: CartState,
	claim: CartPaidRecord,
): Promise<CartPaidRecord | null> {
	if (!cart.sessionId) return null;
	const startedAt = cart.checkoutStartedAt ? Date.parse(cart.checkoutStartedAt) : Number.NaN;
	const found: { paidLater: CartPaidRecord | null } = { paidLater: null };
	try {
		await updateKv<CartPaidRecord>(ctx, cartPaidKey(cart.sessionId), (current) => {
			// A record from this same payment is a retry's own, not another order.
			const other = current?.orderId && current.paymentRef !== claim.paymentRef;
			found.paidLater = other && startedAt < Date.parse(current.paidAt) ? current : null;
			return found.paidLater ? null : claim;
		});
	} catch (err) {
		ctx.log.warn("Could not check the cart for an earlier paid order", {
			orderId: claim.orderId,
			error: err instanceof Error ? err.message : String(err),
		});
	}
	return found.paidLater;
}

async function createClaimedOrder(
	ctx: PluginContext,
	input: CreateOrderInput,
): Promise<{ order: Order; duplicate: boolean }> {
	const { paymentIntent: pi, orderDraftId, providerSplitRequested } = input;
	const cart = settleIncludedTax(input.cartSnapshot);

	const reconcile = reconcilePaymentAmount(
		cart.total.amount,
		pi.amount_received,
		cart.currency,
		pi.currency,
	);
	const integrityHold = !reconcile.ok;
	if (integrityHold) {
		ctx.log.error("Payment amount/currency mismatch — order will be placed on-hold", {
			paymentIntentId: pi.id,
			expected: reconcile.expected,
			received: reconcile.received,
			delta: reconcile.delta,
			amountOk: reconcile.amountOk,
			currencyOk: reconcile.currencyOk,
			expectedCurrency: reconcile.expectedCurrency,
			receivedCurrency: reconcile.receivedCurrency,
		});
	}

	// A pickup order has nothing to deliver, so one address is enough.
	const pickup = cart.shippingMethod?.pickup;
	const shippingAddress = cart.shippingAddress ?? (pickup ? cart.billingAddress : undefined);
	const billingAddress = cart.billingAddress ?? (pickup ? cart.shippingAddress : undefined);
	if (!billingAddress || !shippingAddress) {
		throw new Error("Cart snapshot is missing billing or shipping address — cannot create order.");
	}

	const customerEmail = cart.customerEmail ?? pi.receipt_email ?? billingAddress.firstName;
	if (!customerEmail || !customerEmail.includes("@")) {
		throw new Error("Cart snapshot is missing a valid customer email.");
	}

	// (2) Upsert customer. Walk-in counter sales share one record, which
	// keeps no one's phone number.
	const walkIn = customerEmail.toLowerCase() === WALK_IN_CUSTOMER_EMAIL;
	const customer = await upsertCustomer(ctx, {
		email: customerEmail.toLowerCase(),
		firstName: billingAddress.firstName,
		lastName: billingAddress.lastName,
		...(walkIn ? {} : { phone: billingAddress.phone }),
		currency: cart.currency,
		orderTotalMinor: cart.total.amount,
		...(pi.customer ? { stripeCustomerId: pi.customer } : {}),
	});

	// (3) Sequential order number.
	const orderNumber = await nextOrderNumber(ctx);

	// (4) Build Order + OrderItems.
	const orderId = randomId();
	const now = new Date().toISOString();
	const paidLater = await claimCartPaid(ctx, cart, { orderId, paidAt: now, paymentRef: pi.id });
	if (paidLater) {
		ctx.log.error("Late payment for a replaced checkout — order will be placed on-hold", {
			paymentIntentId: pi.id,
			duplicateOfOrderId: paidLater.orderId,
		});
	}
	const items: OrderItem[] = cart.items.map((line) => {
		const lineItem: OrderItem = {
			id: randomId(),
			orderId,
			productId: line.productId,
			...(line.variantId ? { variantId: line.variantId } : {}),
			sku: line.sku ?? "",
			name: line.title,
			...(line.attributes ? { attributes: line.attributes } : {}),
			quantity: line.quantity,
			unitPrice: line.unitPrice,
			lineSubtotal: line.lineSubtotal,
			discountAmount: zero(cart.currency),
			taxAmount: zero(cart.currency),
			total: line.lineSubtotal,
			isDigital: line.isDigital,
			...(line.vendorId ? { vendorId: line.vendorId } : {}),
			...(line.subscriptionConfig ? { subscriptionConfig: line.subscriptionConfig } : {}),
		};
		return lineItem;
	});

	const due = pi.metadata?.providerId === PAY_ON_DELIVERY;
	const receivedMinor =
		typeof pi.amount_received === "number" ? pi.amount_received : cart.total.amount;
	const paidMinor = due ? 0 : receivedMinor;

	const order: Order = {
		id: orderId,
		orderNumber,
		status: integrityHold || paidLater ? "on-hold" : "processing",
		paymentStatus: due ? "pending" : "paid",
		customerId: customer.id,
		customerEmail: customer.email,
		currency: cart.currency,
		billingAddress,
		shippingAddress,
		...(cart.shippingMethod ? { shippingMethodId: cart.shippingMethod.id } : {}),
		...(cart.shippingMethod ? { shippingMethodLabel: cart.shippingMethod.label } : {}),
		...(cart.vendorShipping?.length ? { vendorShipping: cart.vendorShipping } : {}),
		...(cart.sellerSplits ? { sellerSplits: cart.sellerSplits } : {}),
		...(pickup ? { pickup } : {}),
		subtotal: cart.subtotal,
		discountTotal: cart.discountTotal,
		shippingTotal: cart.shippingTotal,
		taxTotal: cart.taxTotal,
		total: cart.total,
		...(cart.inclusiveTax ? { inclusiveTax: cart.inclusiveTax } : {}),
		paidTotal: money(cart.currency, paidMinor),
		refundedTotal: zero(cart.currency),
		taxLines: cart.taxLines,
		couponCodes: cart.coupons.map((c) => c.code),
		...(providerSplitRequested === undefined ? {} : { providerSplitRequested }),
		stripePaymentIntentId: pi.id,
		...(input.channel ? { channel: input.channel } : {}),
		...(input.soldBy ? { soldBy: input.soldBy } : {}),
		...(input.soldByName ? { soldByName: input.soldByName } : {}),
		providerId: pi.metadata?.providerId ?? "stripe",
		paymentReference: pi.id,
		...(pi.metadata?.checkoutReference ? { checkoutReference: pi.metadata.checkoutReference } : {}),
		...(pi.customer ? { stripeCustomerId: pi.customer } : {}),
		...(pi.latest_charge ? { stripeChargeId: pi.latest_charge } : {}),
		paymentMethodType: pi.payment_method_types?.[0],
		...(cart.notes ? { customerNote: cart.notes } : {}),
		metadata: {
			...input.metadata,
			orderDraftId,
			...(integrityHold
				? {
						paymentAmountMismatch: !reconcile.amountOk,
						paymentCurrencyMismatch: !reconcile.currencyOk,
						expectedAmount: reconcile.expected,
						receivedAmount: reconcile.received,
						expectedCurrency: reconcile.expectedCurrency,
						receivedCurrency: reconcile.receivedCurrency,
					}
				: {}),
			...(paidLater ? { duplicateOfOrderId: paidLater.orderId } : {}),
		},
		createdAt: now,
		updatedAt: now,
		...(due ? {} : { paidAt: now }),
	};

	const persistedOrder = await putOrderWithUniqueNumber(ctx, order);
	// Reassign the local view if retry picked a new orderNumber, so
	// downstream code (stock, coupon usage, lock release, email) sees
	// the number that actually landed on disk.
	Object.assign(order, persistedOrder);
	// This attempt is paid: a later Pay mustn't try to stop it.
	if (cart.sessionId) await clearAttempt(ctx, cart.sessionId, orderDraftId);
	await orderItemsStore(ctx).putMany(
		items.map((it) => ({
			id: it.id,
			// Cast: storage row intentionally omits uniquely-indexed `sku`.
			data: orderItemToStorage(it) as unknown as OrderItem,
		})),
	);

	// (5) Decrement stock + write ledger per line.
	// Errors here are LOUD — the order is persisted but stock invariants
	// are broken. Merchants need this in their alert pipeline, not a
	// buried warn. We continue the loop so the rest of the post-steps
	// (coupon usage, lock release, email) still run; the order row
	// stays intact. A late payment after a sell-out stays on hold.
	let stockHold = false;
	for (const item of items) {
		try {
			await decrementForOrderItem(ctx, item);
		} catch (err) {
			stockHold = true;
			const isOversold = err instanceof OversoldError;
			ctx.log.error(
				isOversold
					? "OVERSOLD: paid order arrived after stock sold out. Order held for review."
					: "Stock decrement failed after paid order. Inventory drift likely.",
				{
					orderId: order.id,
					orderNumber: order.orderNumber,
					orderItemId: item.id,
					productId: item.productId,
					variantId: item.variantId,
					requestedQty: item.quantity,
					error: err instanceof Error ? err.message : String(err),
				},
			);
		}
	}
	if (stockHold) {
		if (order.status !== "on-hold") {
			order.status = "on-hold";
		}
		order.updatedAt = new Date().toISOString();
		order.metadata = { ...order.metadata, stockOversold: true };
		await ordersStore(ctx).put(order.id, order);
	}

	// (6) Coupon usage.
	try {
		await incrementCouponUsage(ctx, cart, order.id, customer.id);
	} catch (err) {
		ctx.log.warn("Coupon usage increment failed", {
			orderId: order.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}

	// (7) Release the soft-lock.
	try {
		await releaseLock(ctx, orderDraftId);
	} catch (err) {
		ctx.log.warn("Stock lock release failed", {
			orderDraftId,
			error: err instanceof Error ? err.message : String(err),
		});
	}

	// (8) Digital download grants (no-op when no digital items present).
	// Withhold grants when amount_received or currency does not match the
	// cart, or the payment duplicates one already made — operator must
	// review the on-hold order before releasing downloads.
	let issued: IssuedGrant[] = [];
	if (!integrityHold && !stockHold && !paidLater) {
		try {
			issued = await issueGrantsForOrder(ctx, order, items);
			if (issued.length > 0) {
				ctx.log.info("Issued download grants", {
					orderId: order.id,
					count: issued.length,
				});
			}
		} catch (err) {
			ctx.log.warn("Download grant issuance failed", {
				orderId: order.id,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	} else {
		ctx.log.warn("Withholding download grants until the operator reviews this on-hold order", {
			orderId: order.id,
			stockHold,
			...(paidLater ? { duplicateOfOrderId: paidLater.orderId } : {}),
			expected: reconcile.expected,
			received: reconcile.received,
			amountOk: reconcile.amountOk,
			currencyOk: reconcile.currencyOk,
			expectedCurrency: reconcile.expectedCurrency,
			receivedCurrency: reconcile.receivedCurrency,
		});
	}

	// (9) Receipt email (swallows its own errors). A walk-in has no address.
	if (!walkIn) {
		await sendOrderReceipt(
			ctx,
			order,
			items,
			undefined,
			issued.map(({ grant, url }) => ({
				name: grant.fileName,
				url,
			})),
		);
	}

	if (!due) await emitOrderPaid(ctx, order);

	// (10) Each vendor's part of the order (swallows its own errors). Like
	// the receipt, a repeated webhook returns at (1) and never gets here.
	await sendVendorOrders(ctx, order, items);

	return { order, duplicate: false };
}

export async function loadOrder(ctx: PluginContext, orderId: string): Promise<Order | null> {
	const raw = await ordersStore(ctx).get(orderId);
	if (!raw) return null;
	return { ...(raw as Order), id: orderId };
}

export async function loadOrderItems(ctx: PluginContext, orderId: string): Promise<OrderItem[]> {
	const result = await orderItemsStore(ctx).query({ where: { orderId }, limit: 200 });
	return result.items.map((r) => orderItemFromStorage(r.id, r.data as OrderItem));
}

export { findOrderByPaymentIntent };
