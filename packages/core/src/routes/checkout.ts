/**
 * Public checkout routes.
 *
 *   POST /checkout/create-intent
 *      body: { customerEmail?, notes? }
 *      auth: session cookie from /cart flow
 *      → creates a Stripe PaymentIntent, reserves stock via soft-locks,
 *        persists a cart snapshot keyed by orderDraftId so the webhook
 *        can replay it on payment_intent.succeeded.
 *      → { clientSecret, orderDraftId, paymentIntentId }
 *
 * Critical: we re-price the cart server-side against current product &
 * variant data. The `unit_price` + `lineSubtotal` on the client-submitted
 * cart are recomputed from source. Inventory availability is checked
 * against live plugin stock − `sumActiveLocksForProduct`.
 */

import type { PluginContext, RouteContext } from "emdash";
import { EARLIER_PAYMENT_PROCESSING, recordAttempt, stopEarlierAttempt } from "../cart/attempt";
import { type PricingPolicy, recalculate } from "../cart/calculate";
import { holdStock, releaseLock, sumActiveLocksForProduct } from "../cart/lock";
import {
	PRICES_INCLUDE_TAX_UNSUPPORTED,
	freezeIncludedTax,
	hasTrustedQuote,
	includedWithStripeTax,
	readPricingPolicy,
} from "../cart/pricing-policy";
import { getCart, save } from "../cart/store";
import { refreshAppliedCoupons } from "../coupons/refresh";
import { readLiveOnHand, recordStamp } from "../inventory/stock";
import { money, zero } from "../money";
import { placeFreeOrder } from "../orders/free";
import { canPayOnDelivery } from "../orders/pay-on-delivery";
import {
	DEFAULT_PAYMENT_PROVIDER_ID,
	type InitCheckoutInput,
	type PaymentProviderSplitAllocation,
	getPaymentProvider,
	isCheckoutRefusedError,
	isCurrencyNotSupportedError,
	isSplitNotPossibleError,
	loadPaymentProviderCredentials,
	providerCheckoutStyles,
	resolveProvider,
	unsupportedHostedCheckoutFeatures,
} from "../payment-provider";
import { normalizeProductFields } from "../products/normalize";
import { resolvePrice } from "../products/pricing";
import { requiresShipping } from "../products/types";
import { isVariantOfProduct } from "../products/variant-guard";
import { getVariant } from "../products/variants";
import { type CheckoutMode, DEFAULT_CHECKOUT_MODE } from "../settings/schema";
import { requoteShipping } from "../shipping/requote";
import {
	type CheckoutLineItem,
	type CheckoutShippingOption,
	createOneTimeCoupon,
} from "../stripe/checkout-sessions";
import type { StripeClientOptions } from "../stripe/client";
import { createPaymentIntent } from "../stripe/payment-intents";
import type { CartLineItem, CartState, SellerSplit, StockLockEntry } from "../types";
import { randomId } from "../util/ids";
import { getPublicSiteUrl } from "../util/site-url";
import { getVendor } from "../vendors/onboarding";
import { computeProviderSplit } from "../vendors/provider-split";
import { ONE_SELLER_PER_CART, vendorSellBlock } from "../vendors/readiness";
import {
	platformShippedItems,
	refreshVendorShipping,
	vendorShippingSettled,
} from "../vendors/shipping";
import { computeSplit, connectEnabled } from "../vendors/split";
import { resolveSessionId } from "./cart";

const DRAFT_PREFIX = "draft:";
const DRAFT_TTL_MS = 15 * 60 * 1000;
const LOCK_TTL_MS = 15 * 60 * 1000;

/**
 * Add-to-cart keeps a cart to one seller where the provider needs it. This
 * answers a cart that holds several anyway, such as a restored one.
 */
const SEVERAL_SELLERS = {
	error:
		"This shop takes one seller per order, and your cart has items from more than one. Remove items until one seller's are left, then order the rest separately.",
	code: ONE_SELLER_PER_CART.code,
};

async function releaseCheckoutReservation(ctx: PluginContext, orderDraftId: string): Promise<void> {
	try {
		await releaseLock(ctx, orderDraftId);
	} catch {
		/* lock may already be gone */
	}
	try {
		await ctx.kv.delete(`${DRAFT_PREFIX}${orderDraftId}`);
	} catch {
		/* draft may already be gone */
	}
}

async function loadStripeClient(ctx: PluginContext): Promise<StripeClientOptions | null> {
	const secret = await ctx.kv.get<string>("settings:stripeSecretKey");
	if (!secret) return null;
	return { secretKey: secret };
}

interface RepriceError {
	lineId: string;
	productId: string;
	reason: string;
}

export interface RepriceResult {
	items: CartLineItem[];
	errors: RepriceError[];
	stockEntries: StockLockEntry[];
}

export async function repriceAndCheckStock(ctx: PluginContext, cart: CartState): Promise<RepriceResult> {
	const errors: RepriceError[] = [];
	const out: CartLineItem[] = [];
	const stockEntries: StockLockEntry[] = [];

	if (!ctx.content) {
		return {
			items: cart.items,
			errors: [
				{
					lineId: "*",
					productId: "*",
					reason: "content access unavailable — cannot re-price",
				},
			],
			stockEntries,
		};
	}

	for (const line of cart.items) {
		const record = await ctx.content.get("products", line.productId);
		if (!record || record.status !== "published") {
			errors.push({ lineId: line.lineId, productId: line.productId, reason: "unavailable" });
			continue;
		}
		const fields = normalizeProductFields(record.data as Record<string, unknown>);
		if (fields.vendorId) {
			// Asked again here: the vendor may have been suspended, or lost their
			// payout account or shipping rules, after the item went into the cart.
			const vendor = await getVendor(ctx, fields.vendorId);
			if (await vendorSellBlock(ctx, vendor, requiresShipping(fields))) {
				errors.push({
					lineId: line.lineId,
					productId: line.productId,
					reason: "seller unavailable",
				});
				continue;
			}
		}
		if (fields.type === "variable" && !line.variantId) {
			errors.push({ lineId: line.lineId, productId: line.productId, reason: "variant required" });
			continue;
		}
		const variant = line.variantId ? await getVariant(ctx, line.variantId) : null;
		if (line.variantId) {
			if (!isVariantOfProduct(variant, record.id)) {
				errors.push({
					lineId: line.lineId,
					productId: line.productId,
					reason: "invalid variant for product",
				});
				continue;
			}
		}
		const priced = resolvePrice({ product: fields, variant, currency: cart.currency });
		if (!priced) {
			errors.push({
				lineId: line.lineId,
				productId: line.productId,
				reason: `not priced in ${cart.currency}`,
			});
			continue;
		}

		// Availability: stockStatus + manageStock + locked units
		if (fields.stockStatus === "outofstock" && fields.backorders !== "yes") {
			errors.push({
				lineId: line.lineId,
				productId: line.productId,
				reason: "out of stock",
			});
			continue;
		}

		// Stock quantity check: live plugin stock minus active locks
		// (excluding this session's own soft-hold). Content stock_quantity
		// is the merchant baseline, not the live count.
		const contentQuantity =
			variant && variant.stockQuantity !== null
				? variant.stockQuantity
				: fields.manageStock
					? fields.stockQuantity
					: null;
		const tracked = contentQuantity !== null;
		if (tracked) {
			const baselineAt = variant?.updatedAt ?? recordStamp(record);
			const onHand =
				(await readLiveOnHand(ctx, line.productId, {
					variantId: line.variantId,
					contentQuantity,
					...(baselineAt ? { baselineAt } : {}),
				})) ?? 0;
			// The shopper's own earlier hold doesn't count against them.
			const locked = await sumActiveLocksForProduct(
				ctx,
				line.productId,
				line.variantId ?? undefined,
				{ excludeSessionId: cart.sessionId },
			);
			const available = onHand - locked;
			if (line.quantity > available && fields.backorders === "no") {
				errors.push({
					lineId: line.lineId,
					productId: line.productId,
					reason: `only ${Math.max(0, available)} available`,
				});
				continue;
			}
		}

		const weightGrams = variant?.weightGrams ?? fields.weightGrams ?? line.weightGrams;
		// What was bought, as it is now, so the order still says so if the
		// variant is edited or deleted later.
		const { sku: _sku, attributes: _attributes, ...kept } = line;
		const sku = variant?.sku ?? fields.sku;
		const hasOptions = Object.keys(variant?.attributes ?? {}).length > 0;
		const repriced: CartLineItem = {
			...kept,
			...(sku ? { sku } : {}),
			...(variant && hasOptions ? { attributes: variant.attributes } : {}),
			unitPrice: priced.unit,
			lineSubtotal: money(priced.unit.currency, priced.unit.amount * line.quantity),
			title: fields.title,
			isDigital: !requiresShipping(fields),
			...(weightGrams !== null && weightGrams !== undefined ? { weightGrams } : {}),
			...(variant?.imageMediaId ? { imageMediaId: variant.imageMediaId } : {}),
		};
		// Pay whoever owns the product now, which is the vendor checked above,
		// not whoever owned it when the line went into the cart.
		if (fields.vendorId) repriced.vendorId = fields.vendorId;
		else delete repriced.vendorId;
		out.push(repriced);

		if (tracked) {
			stockEntries.push({
				productId: line.productId,
				...(line.variantId ? { variantId: line.variantId } : {}),
				quantity: line.quantity,
			});
		}
	}

	return { items: out, errors, stockEntries };
}

/**
 * Whether the cart has the address a payment needs when the provider's page
 * doesn't collect one. Delivery needs a street and town; pickup needs none;
 * a digital cart needs any address (the billing country).
 */
function hasAddressFor(cart: CartState, hasPhysical: boolean, isPickup: boolean): boolean {
	if (isPickup) return true;
	if (hasPhysical) {
		const a = cart.shippingAddress;
		return Boolean(a?.line1?.trim() && a?.city?.trim());
	}
	return Boolean(cart.billingAddress || cart.shippingAddress);
}

function totalsChanged(before: CartState, after: CartState): boolean {
	return (
		before.total.amount !== after.total.amount ||
		before.subtotal.amount !== after.subtotal.amount ||
		before.discountTotal.amount !== after.discountTotal.amount ||
		before.shippingTotal.amount !== after.shippingTotal.amount ||
		// Tax inside a store-priced cart does not change what the shopper pays, so a
		// store marker on either side (a quote taking over it, or its own repricing)
		// is not a change to confirm. Two trusted quotes that differ still are, as in #142.
		(before.inclusiveTax?.source !== "store" &&
			after.inclusiveTax?.source !== "store" &&
			before.taxTotal.amount !== after.taxTotal.amount)
	);
}

/**
 * After server-side reprice + stock check: refresh coupons, re-quote
 * shipping, and recalculate. Returns the corrected cart. Callers that
 * observe a totals drift vs the pre-check cart should 409 with the
 * corrected cart so the client can confirm before charging.
 */
async function finalizeCheckoutCart(
	ctx: PluginContext,
	cart: CartState,
	repricedItems: CartLineItem[],
	policy: PricingPolicy,
): Promise<CartState> {
	let next: CartState = { ...cart, items: repricedItems };
	// Worked out below from this cart, never read from a stored one.
	delete next.sellerSplits;
	next = await refreshAppliedCoupons(ctx, next);
	// From the vendor records, never from the amounts stored on the cart.
	next = await refreshVendorShipping(ctx, next);
	next = await requoteShipping(ctx, next);
	// A trusted quote already saved on the cart is kept as saved. A cart holding
	// the shop's own inclusive marker takes a freshly supplied quote.
	const savedTrusted = cart.inclusiveTax && cart.inclusiveTax.source !== "store";
	const renewalPolicy =
		savedTrusted && policy.inclusiveTax ? { ...policy, inclusiveTax: undefined } : policy;
	return recalculate(next, renewalPolicy);
}

/**
 * The 409 for a cart holding physical lines whose vendor does not ship to its
 * country, or null. The corrected cart is saved so the storefront shows the
 * same lines.
 */
async function vendorDoesNotShip(ctx: PluginContext, cart: CartState): Promise<Response | null> {
	// A vendor's physical lines with no fee and no refusal: the country is
	// blank, so their shipping cannot be priced. Never charge without it.
	if (!(await vendorShippingSettled(ctx, cart))) {
		await save(ctx, cart);
		return Response.json(
			{
				error: "Pick a ship-to country before paying.",
				code: "shipping_location_required",
				cart,
			},
			{ status: 409 },
		);
	}
	if (!cart.unshippableLineIds?.length) return null;
	await save(ctx, cart);
	return Response.json(
		{
			error: "Some items in your cart can't be shipped to your country. Remove them to continue.",
			code: "vendor_does_not_ship",
			lineIds: cart.unshippableLineIds,
			cart,
		},
		{ status: 409 },
	);
}

/** Whether the shopper has to pick one of the store's own shipping methods. */
async function platformMethodRequired(ctx: PluginContext, cart: CartState): Promise<boolean> {
	return (await platformShippedItems(ctx, cart.items)).some((line) => !line.isDigital);
}

/**
 * What each renewal of a subscription cart charges: the items at full
 * price, their tax, and the chosen shipping method at its own rate. A
 * coupon, free shipping included, discounts the first payment only, so
 * the renewal is the cart without its coupons.
 */
async function renewalCartFor(
	ctx: PluginContext,
	cart: CartState,
	policy: PricingPolicy,
): Promise<CartState> {
	if (cart.coupons.length === 0) return cart;
	const next = await requoteShipping(ctx, { ...cart, coupons: [] });
	return recalculate(next, policy);
}

export const checkoutRoutes = {
	"checkout/create-intent": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const input = (routeCtx.input ?? {}) as {
				customerEmail?: string;
				notes?: string;
				/** The total the shopper saw on the Pay button. */
				expectedTotal?: { amount?: unknown; currency?: unknown };
			};
			const expected = input.expectedTotal;
			if (
				expected !== undefined &&
				(typeof expected !== "object" ||
					expected === null ||
					!Number.isInteger(expected.amount) ||
					typeof expected.currency !== "string")
			) {
				return new Response(
					JSON.stringify({ error: "expectedTotal must be { amount: integer, currency: string }" }),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				);
			}

			const { sessionId } = resolveSessionId(routeCtx.request);
			const cart = await getCart(ctx, sessionId);
			if (!cart || cart.items.length === 0) {
				return new Response(JSON.stringify({ error: "Cart is empty" }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}

			const client = await loadStripeClient(ctx);
			if (!client) {
				return new Response(
					JSON.stringify({ error: "Stripe not configured (settings:stripeSecretKey)" }),
					{ status: 500, headers: { "Content-Type": "application/json" } },
				);
			}

			const configuredProvider =
				(await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
			const checkoutMode =
				(await ctx.kv.get<CheckoutMode>("settings:checkoutMode")) ?? DEFAULT_CHECKOUT_MODE;
			if (configuredProvider !== "stripe" && checkoutMode !== "embedded") {
				return new Response(
					JSON.stringify({
						error: `Embedded PaymentIntents are Stripe-only. Use /checkout/create-session for payment provider "${configuredProvider}", or set checkoutMode=embedded to keep Stripe Elements.`,
					}),
					{ status: 409, headers: { "Content-Type": "application/json" } },
				);
			}

			// Stamp any newly-provided email/notes onto the cart.
			const withContact: CartState = {
				...cart,
				...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
				...(input.notes ? { notes: input.notes } : {}),
			};

			// Server-side re-price + stock check.
			const { items, errors, stockEntries } = await repriceAndCheckStock(ctx, withContact);
			if (errors.length > 0) {
				return new Response(JSON.stringify({ error: "Cart validation failed", errors }), {
					status: 409,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (!withContact.customerEmail || !withContact.customerEmail.includes("@")) {
				return new Response(JSON.stringify({ error: "customerEmail is required" }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}
			const policy = await readPricingPolicy(ctx);
			if (includedWithStripeTax(policy, hasTrustedQuote(policy, withContact))) {
				return Response.json(PRICES_INCLUDE_TAX_UNSUPPORTED, { status: 409 });
			}
			// A PaymentIntent has no automatic_tax, and core returns zero tax for
			// this mode, so charging here would collect no tax at all. Only a trusted
			// quote exempts a cart: the shop's own inclusive marker is stale here.
			if (policy.taxMode === "stripe_tax" && !hasTrustedQuote(policy, cart)) {
				return Response.json(
					{
						error:
							"Stripe Tax needs Stripe's hosted checkout. Set the checkout mode to hosted in Settings, or set the tax mode to flat or table in Settings → Tax.",
						code: "stripe_tax_requires_hosted_checkout",
					},
					{ status: 409 },
				);
			}
			const recalculated = await finalizeCheckoutCart(ctx, withContact, items, policy);
			// Local pickup: nothing is delivered, so one address is enough, as
			// at hosted checkout (the order uses it for both). Decided on the
			// re-quoted cart: a pickup method no longer offered is dropped there.
			const isPickup = recalculated.shippingMethod?.pickup !== undefined;
			if (
				isPickup
					? !recalculated.billingAddress && !recalculated.shippingAddress
					: !recalculated.billingAddress || !recalculated.shippingAddress
			) {
				return new Response(
					JSON.stringify({
						error: isPickup
							? "A billing address is required"
							: "Billing and shipping addresses are required",
					}),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				);
			}
			const unshippable = await vendorDoesNotShip(ctx, recalculated);
			if (unshippable) return unshippable;
			// Same rule as create-session: the form asks for the intent as soon as
			// the address is saved, which is before the shopper picks a rate.
			if ((await platformMethodRequired(ctx, recalculated)) && !recalculated.shippingMethod) {
				await save(ctx, recalculated);
				return Response.json(
					{
						error: "Choose an available delivery option before paying.",
						code: "shipping_selection_required",
						cart: recalculated,
					},
					{ status: 409 },
				);
			}
			// Never charge a total the shopper didn't see: the stored cart may
			// have changed (another tab) since the Pay button showed it.
			const differsFromShown =
				expected !== undefined &&
				(expected.amount !== recalculated.total.amount ||
					String(expected.currency).toUpperCase() !== recalculated.total.currency);
			if (totalsChanged(withContact, recalculated) || differsFromShown) {
				await save(ctx, recalculated);
				return new Response(
					JSON.stringify({
						error: "Cart totals changed — review and retry checkout",
						code: "cart_totals_changed",
						cart: recalculated,
					}),
					{ status: 409, headers: { "Content-Type": "application/json" } },
				);
			}
			if (recalculated.total.amount <= 0) {
				return new Response(JSON.stringify({ error: "Order total must be positive" }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}
			await save(ctx, recalculated);
			// Stop the shopper's earlier attempt first, so both can't be paid.
			if (!(await stopEarlierAttempt(ctx, sessionId))) {
				return Response.json(EARLIER_PAYMENT_PROCESSING, { status: 409 });
			}

			const orderDraftId = randomId();
			// Kept on the draft only, so a late payment for this attempt can
			// be checked against a later one that was already paid.
			const startedCart: CartState = {
				...recalculated,
				checkoutStartedAt: new Date().toISOString(),
			};
			let reserved = false;

			try {
				// Stock soft-lock. It replaces this shopper's earlier hold, so
				// pressing Pay again doesn't reserve the same units twice.
				await holdStock(ctx, orderDraftId, sessionId, stockEntries, { ttlMs: LOCK_TTL_MS });
				reserved = stockEntries.length > 0;

				// Vendor split (Connect). When enabled and cart has vendor items,
				// route the PI to the connected account with an application fee.
				// For v1.0 we only support single-vendor carts when Connect is on;
				// mixed platform+vendor or multi-vendor carts return 501 and the
				// merchant is directed to enable/disable Connect or split orders.
				let transferData: { destination: string; amount?: number } | undefined;
				let applicationFeeAmount: number | undefined;
				let sellerSplits: SellerSplit[] | undefined;

				if (await connectEnabled(ctx)) {
					try {
						const plan = await computeSplit(ctx, recalculated);
						if (plan.mode === "single-vendor") {
							const g = plan.vendorGroups[0];
							if (!g) {
								return new Response(JSON.stringify({ error: "Split plan missing vendor group" }), {
									status: 500,
									headers: { "Content-Type": "application/json" },
								});
							}
							// No transfer amount: the vendor receives the charge less the fee.
							transferData = { destination: g.stripeAccountId };
							applicationFeeAmount = g.applicationFee.amount;
							sellerSplits = plan.sellers;
						} else if (plan.mode === "multi-vendor") {
							return new Response(
								JSON.stringify({
									...SEVERAL_SELLERS,
									vendors: plan.vendorGroups.map((g) => g.vendorId),
								}),
								{ status: 501, headers: { "Content-Type": "application/json" } },
							);
						}
					} catch (err) {
						return new Response(
							JSON.stringify({
								error: err instanceof Error ? err.message : "Vendor split computation failed",
							}),
							{ status: 409, headers: { "Content-Type": "application/json" } },
						);
					}
				}

				// Snapshot for webhook replay.
				await ctx.kv.set(`${DRAFT_PREFIX}${orderDraftId}`, {
					cart: freezeIncludedTax(
						sellerSplits ? { ...startedCart, sellerSplits } : startedCart,
						policy,
					),
					ttlMs: DRAFT_TTL_MS,
					createdAt: new Date().toISOString(),
				});
				reserved = true;

				const pi = await createPaymentIntent(
					ctx,
					{
						amount: recalculated.total.amount,
						currency: recalculated.currency.toLowerCase(),
						receiptEmail: recalculated.customerEmail,
						description: `Order draft ${orderDraftId}`,
						metadata: {
							orderDraftId,
							sessionId,
							siteUrl: ctx.site.url,
						},
						automaticPaymentMethods: { enabled: true },
						...(transferData ? { transferData } : {}),
						...(applicationFeeAmount !== undefined ? { applicationFeeAmount } : {}),
					},
					client,
					`pi:${orderDraftId}`,
				);

				reserved = false;
				await recordAttempt(ctx, sessionId, {
					orderDraftId,
					providerId: "stripe",
					kind: "intent",
					reference: pi.id,
				});
				// Return a raw Response to match the wire shape of every other
				// storefront route (cart/*, orders/*, etc.). Returning a plain
				// object would trigger emdash's default `apiSuccess(data)`
				// envelope, which wraps the payload as `{ data: { ... } }` —
				// CheckoutFormIsland expects the unwrapped object and reads
				// `body.clientSecret` directly. Without this the payment step
				// renders <Elements> with an undefined clientSecret and Stripe
				// fails to mount the PaymentElement, so step 2 looks empty.
				return new Response(
					JSON.stringify({
						clientSecret: pi.client_secret,
						paymentIntentId: pi.id,
						orderDraftId,
						total: recalculated.total,
						currency: recalculated.currency,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			} finally {
				if (reserved) await releaseCheckoutReservation(ctx, orderDraftId);
			}
		},
	},

	/**
	 * Hosted-checkout handoff — creates a Stripe Checkout Session and
	 * returns the URL the browser should redirect to.
	 *
	 *   POST /checkout/create-session
	 *   body: { notes? }      (email + full address collected by Stripe)
	 *
	 * Pre-conditions the storefront already satisfied before calling:
	 *   • Cart has at least one item.
	 *   • Cart has a `shippingAddress` — even a partial one is fine; we
	 *     only need the country to have picked a zone. Stripe
	 *     collects the full address on its page and the webhook merges
	 *     it back in via `session.shipping_details`.
	 *   • Cart has a `shippingMethod` (set via `cart/shipping-method`).
	 *     That single rate is passed to Stripe so the customer can't
	 *     downgrade to something we didn't price. Free-shipping carts
	 *     and digital-only carts skip this.
	 *
	 * Post-payment, Stripe fires both `checkout.session.completed` and
	 * `payment_intent.succeeded`. The session handler is authoritative
	 * for hosted-mode orders (it has the collected addresses); the PI
	 * handler short-circuits when it sees `metadata.checkoutMode ===
	 * "hosted"` on the PI, letting the session-level flow own order
	 * creation. See `routes/webhook.ts`.
	 *
	 * Hosted session creation goes through `resolveProvider()` so a
	 * registered non-Stripe adapter can own the redirect. Default
	 * `"stripe"` maps onto the same Checkout Session fields this route
	 * has always sent (shipping, tax, subscriptions, Connect).
	 */
	"checkout/create-session": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			if (routeCtx.request.method !== "POST") {
				return new Response(null, { status: 405, headers: { Allow: "POST" } });
			}
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const input = (routeCtx.input ?? {}) as {
				notes?: string;
				customerEmail?: string;
				providerId?: string;
				payOnDelivery?: boolean;
			};
			const payOnDelivery = input.payOnDelivery === true;

			const { sessionId } = resolveSessionId(routeCtx.request);
			const cart = await getCart(ctx, sessionId);
			if (!cart || cart.items.length === 0) {
				return new Response(JSON.stringify({ error: "Cart is empty" }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}

			const requestedProviderId =
				typeof input.providerId === "string" ? input.providerId.trim() : "";
			const provider = requestedProviderId
				? getPaymentProvider(requestedProviderId)
				: await resolveProvider(ctx.kv);
			if (!provider) {
				return Response.json(
					{ error: "The selected payment provider is unavailable." },
					{ status: 409 },
				);
			}
			const checkoutMode =
				(await ctx.kv.get<CheckoutMode>("settings:checkoutMode")) ?? DEFAULT_CHECKOUT_MODE;
			// For providers other than Stripe, "embedded" means on-page checkout
			// with that provider. (Stripe's on-page flow is Elements, through
			// checkout/create-intent; create-session stays hosted for Stripe.)
			const onPage = provider.id !== "stripe" && checkoutMode === "embedded";
			if (onPage && !providerCheckoutStyles(provider).includes("on_page")) {
				return new Response(
					JSON.stringify({
						error: `${provider.label} doesn't offer on-page checkout. Set the checkout flow to hosted in DashCommerce settings.`,
					}),
					{ status: 409, headers: { "Content-Type": "application/json" } },
				);
			}
			// An order to be paid on delivery needs no provider, so none has to be set up.
			const creds =
				(await loadPaymentProviderCredentials(ctx.kv, provider.id)) ??
				(payOnDelivery ? { secretKey: "" } : null);
			if (requestedProviderId && (!creds?.secretKey || !creds.webhookSecret)) {
				return Response.json(
					{ error: "The selected payment provider is unavailable." },
					{ status: 409 },
				);
			}
			if (!creds) {
				const message =
					provider.id === "stripe"
						? "Stripe not configured (settings:stripeSecretKey)"
						: `Payment provider "${provider.id}" is not configured`;
				return new Response(JSON.stringify({ error: message }), {
					status: 500,
					headers: { "Content-Type": "application/json" },
				});
			}
			const client = { secretKey: creds.secretKey };

			const withContact: CartState = {
				...cart,
				...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
				...(input.notes ? { notes: input.notes } : {}),
			};

			const { items, errors, stockEntries } = await repriceAndCheckStock(ctx, withContact);
			if (errors.length > 0) {
				return new Response(JSON.stringify({ error: "Cart validation failed", errors }), {
					status: 409,
					headers: { "Content-Type": "application/json" },
				});
			}

			const policy = await readPricingPolicy(ctx);
			if (includedWithStripeTax(policy, hasTrustedQuote(policy, cart))) {
				return Response.json(PRICES_INCLUDE_TAX_UNSUPPORTED, { status: 409 });
			}
			// Stripe Tax is calculated by Stripe at checkout; core deliberately
			// returns zero tax for this mode. A provider that does not implement
			// Stripe's automatic_tax would charge the pre-tax total, so fail
			// loudly instead of silently undercharging.
			// Only a trusted quote exempts a cart: the shop's own inclusive marker on a
			// saved cart is stale once the mode is Stripe Tax.
			const trustedQuote = hasTrustedQuote(policy, cart);
			if (policy.taxMode === "stripe_tax" && !trustedQuote && provider.id !== "stripe") {
				return new Response(
					JSON.stringify({
						error:
							"Stripe Tax is only available with Stripe. Set the tax mode to flat or table in Settings → Tax, or switch to Stripe.",
						code: "stripe_tax_requires_stripe",
					}),
					{ status: 409, headers: { "Content-Type": "application/json" } },
				);
			}
			const recalculated = await finalizeCheckoutCart(ctx, withContact, items, policy);
			const hasPhysical = recalculated.items.some((line) => !line.isDigital);
			if (hasPhysical && !recalculated.shippingAddress?.country) {
				await save(ctx, recalculated);
				return Response.json(
					{
						error: "Pick a ship-to country before paying.",
						code: "shipping_location_required",
						cart: recalculated,
					},
					{ status: 409 },
				);
			}
			const unshippable = await vendorDoesNotShip(ctx, recalculated);
			if (unshippable) return unshippable;
			if ((await platformMethodRequired(ctx, recalculated)) && !recalculated.shippingMethod) {
				await save(ctx, recalculated);
				return Response.json(
					{
						error: "Choose an available delivery option before paying.",
						code: "shipping_selection_required",
						cart: recalculated,
					},
					{ status: 409 },
				);
			}
			if (totalsChanged(withContact, recalculated)) {
				await save(ctx, recalculated);
				return new Response(
					JSON.stringify({
						error: "Cart totals changed — review and retry checkout",
						code: "cart_totals_changed",
						cart: recalculated,
					}),
					{ status: 409, headers: { "Content-Type": "application/json" } },
				);
			}
			// shortcut: a free cart still needs a configured provider to reach this point; move the provider checks below it if free-only stores appear.
			if (recalculated.total.amount <= 0) {
				await save(ctx, recalculated);
				// An earlier paid attempt for this cart could still be paid.
				if (!(await stopEarlierAttempt(ctx, sessionId))) {
					return Response.json(EARLIER_PAYMENT_PROCESSING, { status: 409 });
				}
				return placeFreeOrder(ctx, recalculated, routeCtx.request, getPublicSiteUrl(ctx));
			}
			if (payOnDelivery) {
				await save(ctx, recalculated);
				// The method was quoted again from the stored one just above.
				if (
					!recalculated.shippingMethod?.payOnDelivery ||
					!canPayOnDelivery(recalculated, policy)
				) {
					return Response.json(
						{
							error: "This order can't be paid on delivery. Choose another way to pay.",
							code: "pay_on_delivery_unavailable",
							cart: recalculated,
						},
						{ status: 409 },
					);
				}
				if (!(await stopEarlierAttempt(ctx, sessionId))) {
					return Response.json(EARLIER_PAYMENT_PROCESSING, { status: 409 });
				}
				return placeFreeOrder(
					ctx,
					recalculated,
					routeCtx.request,
					getPublicSiteUrl(ctx),
					true,
				);
			}
			if (!provider.supportsCurrency(recalculated.currency)) {
				return new Response(
					JSON.stringify({
						error: `Currency "${recalculated.currency}" is not supported by payment provider "${provider.id}".`,
					}),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				);
			}
			// Local pickup: nothing is delivered, so no delivery address.
			const isPickup = recalculated.shippingMethod?.pickup !== undefined;
			if (!provider.collectsCustomerDetails) {
				const missing = [
					...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recalculated.customerEmail ?? "") ? [] : ["email"]),
					...(hasAddressFor(recalculated, hasPhysical, isPickup) ? [] : ["address"]),
				];
				if (missing.length > 0) {
					return new Response(
						JSON.stringify({
							error: `${provider.label} needs the customer's ${missing.join(" and ")} before payment. Send them with cart/contact.`,
							code: "customer_details_required",
							missing,
						}),
						{ status: 409, headers: { "Content-Type": "application/json" } },
					);
				}
			}
			await save(ctx, recalculated);
			// As in create-intent.
			if (!(await stopEarlierAttempt(ctx, sessionId))) {
				return Response.json(EARLIER_PAYMENT_PROCESSING, { status: 409 });
			}

			const orderDraftId = randomId();
			// On the draft only, as in create-intent.
			const startedCart: CartState = {
				...recalculated,
				checkoutStartedAt: new Date().toISOString(),
			};
			let reserved = false;

			try {
				// Replaces this shopper's earlier hold, as in create-intent.
				await holdStock(ctx, orderDraftId, sessionId, stockEntries, { ttlMs: LOCK_TTL_MS });
				reserved = stockEntries.length > 0;

				await ctx.kv.set(`${DRAFT_PREFIX}${orderDraftId}`, {
					cart: freezeIncludedTax(startedCart, policy),
					ttlMs: DRAFT_TTL_MS,
					createdAt: new Date().toISOString(),
					providerId: provider.id,
				});
				reserved = true;

				// Decide session mode. Stripe Checkout requires a session to
				// be entirely one-off (`payment`) or entirely recurring
				// (`subscription`) — a mixed cart needs the Invoice/Checkout
				// "add adjustable line items" feature which we don't ship in
				// v1.0. Gate mixed carts with a 409 and ask the customer to
				// split.
				const subscriptionLines = recalculated.items.filter((l) => !!l.subscriptionConfig);
				const oneTimeLines = recalculated.items.filter((l) => !l.subscriptionConfig);
				const isSubscriptionCart = subscriptionLines.length > 0 && oneTimeLines.length === 0;
				if (subscriptionLines.length > 0 && oneTimeLines.length > 0) {
					return new Response(
						JSON.stringify({
							error:
								"Subscription and one-time items can't be purchased together. Place them as separate orders.",
						}),
						{ status: 409, headers: { "Content-Type": "application/json" } },
					);
				}
				let transferDataPreview: { destination: string; amount?: number } | undefined;
				let applicationFeePreview: number | undefined;
				const hasVendorItems = recalculated.items.some((item) => item.vendorId);
				// Recurring vendor splits are not implemented for any provider:
				// Stripe's subscription path does not send transfer_data, and
				// Flutterwave's Payment Plans do not guarantee subaccount payouts on
				// renewal. Refuse rather than underpay the vendor.
				if (isSubscriptionCart && hasVendorItems) {
					return new Response(
						JSON.stringify({
							error:
								"Subscription carts with vendor-owned items are not supported yet. Split the subscription from the vendor items.",
							code: "subscription_vendor_items",
						}),
						{ status: 409, headers: { "Content-Type": "application/json" } },
					);
				}
				if (provider.id === "stripe" && (await connectEnabled(ctx))) {
					try {
						const plan = await computeSplit(ctx, recalculated);
						if (plan.mode === "single-vendor") {
							const g = plan.vendorGroups[0];
							if (g) {
								transferDataPreview = { destination: g.stripeAccountId };
								applicationFeePreview = g.applicationFee.amount;
							}
						}
					} catch {
						// Split errors are returned later on the Connect path; capability
						// check only needs to know whether Connect was requested.
					}
				}
				const unsupported = unsupportedHostedCheckoutFeatures(provider, {
					coupons: recalculated.discountTotal.amount > 0 && !isSubscriptionCart,
					connect: Boolean(transferDataPreview) || applicationFeePreview !== undefined,
					subscriptions: isSubscriptionCart,
					splits: provider.id !== "stripe" && hasVendorItems,
				});
				if (unsupported.length > 0) {
					return new Response(
						JSON.stringify({
							error: `Payment provider "${provider.id}" does not support: ${unsupported.join(", ")}. Remove those cart features or use a provider that declares them.`,
							unsupported,
						}),
						{ status: 409, headers: { "Content-Type": "application/json" } },
					);
				}

				// Non-Stripe split: core computes exact per-vendor minor amounts
				// from trusted cart prices and the vendor's payout account. The
				// provider only routes them.
				let allocations: PaymentProviderSplitAllocation[] | undefined;
				let platformRemainderMinor: number | undefined;
				let sellerSplits: SellerSplit[] | undefined;
				if (provider.id !== "stripe" && hasVendorItems) {
					try {
						const plan = await computeProviderSplit(ctx, recalculated, provider.id);
						allocations = plan.allocations;
						platformRemainderMinor = plan.platformRemainderMinor;
						sellerSplits = plan.sellers;
					} catch (err) {
						return new Response(
							JSON.stringify({
								error: err instanceof Error ? err.message : "Vendor split computation failed",
							}),
							{ status: 409, headers: { "Content-Type": "application/json" } },
						);
					}
				}

				// Tax mode "stripe_tax" means defer tax calculation to Stripe.
				// Stripe Tax requires line items to declare tax_behavior so it
				// knows whether the price is pre- or post-tax. We default to
				// "exclusive" (add tax on top), which is the common online
				// store shape.
				const stripeTaxEnabled = policy.taxMode === "stripe_tax" && !recalculated.inclusiveTax;

				// Build Checkout Session line items from the re-priced cart.
				// Product lines use unit prices (pre-discount). Shipping is passed
				// as `shipping_options` (the Stripe provider turns it into a
				// recurring line item in subscription mode, where Stripe refuses
				// `shipping_options`). Flat/table tax is appended as its own
				// line item (stripe_tax uses automatic_tax instead). Merchant
				// coupon discounts are applied via a one-time Stripe Coupon so
				// the hosted total matches cart.total.
				//
				// A subscription's lines describe what every renewal charges
				// (`renewal`: the cart without its coupons), so tax and shipping
				// recur with the product. The coupon then takes the first
				// payment down to the cart total.
				const renewal = isSubscriptionCart
					? await renewalCartFor(ctx, recalculated, policy)
					: undefined;
				const renewalInterval = subscriptionLines[0]?.subscriptionConfig
					? {
							interval: subscriptionLines[0].subscriptionConfig.interval,
							intervalCount: subscriptionLines[0].subscriptionConfig.intervalCount,
						}
					: undefined;
				const linesSource = renewal ?? recalculated;
				const lineItems: CheckoutLineItem[] = recalculated.items.map((line) => ({
					amount: line.unitPrice.amount,
					currency: line.unitPrice.currency.toLowerCase(),
					name: line.title,
					quantity: line.quantity,
					metadata: {
						productId: line.productId,
						...(line.variantId ? { variantId: line.variantId } : {}),
					},
					...(line.subscriptionConfig
						? {
								recurring: {
									interval: line.subscriptionConfig.interval,
									intervalCount: line.subscriptionConfig.intervalCount,
								},
							}
						: {}),
					...(stripeTaxEnabled ? { taxBehavior: "exclusive" as const } : {}),
				}));

				if (!stripeTaxEnabled && !linesSource.inclusiveTax && linesSource.taxTotal.amount > 0) {
					const taxLabel =
						linesSource.taxLines
							.map((l) => l.label)
							.filter(Boolean)
							.join(", ") || "Tax";
					lineItems.push({
						amount: linesSource.taxTotal.amount,
						currency: recalculated.currency.toLowerCase(),
						name: taxLabel,
						quantity: 1,
						metadata: { kind: "tax" },
						...(renewal && renewalInterval ? { recurring: renewalInterval } : {}),
					});
				}

				// A provider is given one shipping amount to charge. With vendors'
				// fees in the cart that is the whole shipping total, under a plain
				// label; the cart and the order keep the per-seller amounts.
				const shippingOptions: CheckoutShippingOption[] = linesSource.vendorShipping?.length
					? [
							{
								displayName: "Shipping",
								amount: linesSource.shippingTotal.amount,
								currency: linesSource.shippingTotal.currency.toLowerCase(),
								...(linesSource.shippingMethod
									? { metadata: { shippingMethodId: linesSource.shippingMethod.id } }
									: {}),
							},
						]
					: linesSource.shippingMethod
						? [
								{
									displayName: linesSource.shippingMethod.label,
									amount: linesSource.shippingMethod.amount.amount,
									currency: linesSource.shippingMethod.amount.currency.toLowerCase(),
									metadata: { shippingMethodId: linesSource.shippingMethod.id },
								},
							]
						: [];

				// Use getPublicSiteUrl() to ensure we never use localhost or stale
				// database options (emdash:site_url) for Stripe redirect URLs.
				// Production deployments must set SITE_URL environment variable.
				const siteUrl = getPublicSiteUrl(ctx);

				// Pass `{CHECKOUT_SESSION_ID}` literally — Stripe substitutes
				// it server-side on redirect.
				const successUrl = `${siteUrl}/thank-you/${encodeURIComponent(orderDraftId)}?session_id={CHECKOUT_SESSION_ID}`;
				const cancelUrl = `${siteUrl}/checkout?canceled=1`;

				// Vendor split (Connect). Reuses the single-vendor path from
				// create-intent. Multi-vendor carts are rejected the same way.
				let transferData: { destination: string; amount?: number } | undefined;
				let applicationFeeAmount: number | undefined;
				if (provider.id === "stripe" && (await connectEnabled(ctx))) {
					try {
						const plan = await computeSplit(ctx, recalculated);
						if (plan.mode === "single-vendor") {
							const g = plan.vendorGroups[0];
							if (!g) {
								return new Response(JSON.stringify({ error: "Split plan missing vendor group" }), {
									status: 500,
									headers: { "Content-Type": "application/json" },
								});
							}
							// No transfer amount: the vendor receives the charge less the fee.
							transferData = { destination: g.stripeAccountId };
							applicationFeeAmount = g.applicationFee.amount;
							sellerSplits = plan.sellers;
						} else if (plan.mode === "multi-vendor") {
							return new Response(
								JSON.stringify({
									...SEVERAL_SELLERS,
									vendors: plan.vendorGroups.map((g) => g.vendorId),
								}),
								{ status: 501, headers: { "Content-Type": "application/json" } },
							);
						}
					} catch (err) {
						return new Response(
							JSON.stringify({
								error: err instanceof Error ? err.message : "Vendor split failed",
							}),
							{ status: 409, headers: { "Content-Type": "application/json" } },
						);
					}
				}

				const metadata: Record<string, string> = {
					orderDraftId,
					sessionId,
					siteUrl: ctx.site.url,
					checkoutMode: "hosted",
					kind: isSubscriptionCart ? "subscription" : "payment",
				};

				// Subscriptions need a single trial window across the whole
				// cart (Checkout doesn't allow per-line trials for
				// price_data). We use the longest trial declared by any sub
				// item — most carts have one line anyway.
				const subscriptionTrialPeriodDays = isSubscriptionCart
					? subscriptionLines
							.map((l) => l.subscriptionConfig?.trialDays ?? 0)
							.reduce((max, v) => (v > max ? v : max), 0)
					: 0;

				// Rough product id hint so webhooks can correlate the
				// created Subscription row back to our content entry without
				// parsing line items. When multiple sub lines exist (not
				// common in v1 but possible), the first is stored; finer
				// mapping is still available via line_items expand.
				const subscriptionMetadata = isSubscriptionCart
					? {
							orderDraftId,
							sessionId,
							dashcommerceProductId: subscriptionLines[0]?.productId ?? "",
							...(subscriptionLines[0]?.variantId
								? { dashcommerceVariantId: subscriptionLines[0].variantId }
								: {}),
						}
					: undefined;

				// A subscription's lines add up to the renewal amount, so its
				// first-payment coupon is whatever takes that down to the cart
				// total: the cart discount plus the tax and shipping it saved.
				// Trials are left as they were (no coupon).
				let couponAmountOff = 0;
				let couponName = recalculated.coupons.map((c) => c.code).join("+") || "Cart discount";
				if (!isSubscriptionCart) {
					couponAmountOff = recalculated.discountTotal.amount;
				} else if (renewal && subscriptionTrialPeriodDays === 0) {
					couponAmountOff = renewal.total.amount - recalculated.total.amount;
					couponName =
						renewal.taxTotal.amount > recalculated.taxTotal.amount
							? "First payment discount (incl. tax)"
							: "First payment discount";
					if (couponAmountOff < 0) {
						ctx.log.warn("Subscription renewal is less than the first payment", {
							orderDraftId,
							renewal: renewal.total.amount,
							total: recalculated.total.amount,
						});
						couponAmountOff = 0;
					}
				}

				let stripeDiscountCouponId: string | undefined;
				if (provider.id === "stripe" && couponAmountOff > 0) {
					const stripeCoupon = await createOneTimeCoupon(
						ctx,
						{
							amountOff: couponAmountOff,
							currency: recalculated.currency,
							name: couponName,
						},
						client,
						`coupon:${orderDraftId}`,
					);
					stripeDiscountCouponId = stripeCoupon.id;
				}

				const initCheckout: InitCheckoutInput = {
					orderDraftId,
					amount: recalculated.total.amount,
					...(renewal ? { renewalAmount: renewal.total.amount } : {}),
					currency: recalculated.currency,
					customer: {
						email: recalculated.customerEmail ?? "",
					},
					lineItems: lineItems.map((li) => ({
						name: li.name,
						amount: li.amount,
						currency: li.currency,
						quantity: li.quantity,
						...(li.metadata ? { metadata: li.metadata } : {}),
						...(li.recurring ? { recurring: li.recurring } : {}),
						...(li.taxBehavior ? { taxBehavior: li.taxBehavior } : {}),
					})),
					successUrl,
					cancelUrl,
					mode: isSubscriptionCart ? "subscription" : "payment",
					billingAddressCollection: "auto",
					allowPromotionCodes: false,
					clientReferenceId: orderDraftId,
					metadata,
					...(allocations ? { allocations } : {}),
					...(platformRemainderMinor !== undefined ? { platformRemainderMinor } : {}),
					...(hasPhysical && !isPickup && recalculated.shippingAddress
						? {
								shippingAddressCollection: {
									allowedCountries: [recalculated.shippingAddress.country],
								},
							}
						: {}),
					...(shippingOptions.length > 0
						? {
								shippingOptions: shippingOptions.map((s) => ({
									id: s.metadata?.shippingMethodId,
									label: s.displayName,
									amount: s.amount,
									currency: s.currency,
									...(s.metadata ? { metadata: s.metadata } : {}),
								})),
							}
						: {}),
					...(stripeTaxEnabled ? { automaticTax: true } : {}),
					...(subscriptionMetadata ? { subscriptionMetadata } : {}),
					...(subscriptionTrialPeriodDays > 0 ? { subscriptionTrialPeriodDays } : {}),
					...(stripeDiscountCouponId ? { discounts: [{ coupon: stripeDiscountCouponId }] } : {}),
					...(!isSubscriptionCart
						? {
								paymentIntentMetadata: {
									orderDraftId,
									sessionId,
									checkoutMode: "hosted",
								},
								...(recalculated.customerEmail
									? { paymentIntentReceiptEmail: recalculated.customerEmail }
									: {}),
								...(transferData ? { transferData } : {}),
								...(applicationFeeAmount !== undefined ? { applicationFeeAmount } : {}),
							}
						: {}),
				};

				let checkoutResult: Awaited<ReturnType<typeof provider.initCheckout>>;
				try {
					checkoutResult = await provider.initCheckout(
						ctx,
						{ ...initCheckout, checkoutStyle: onPage ? "on_page" : "hosted" },
						creds,
					);
				} catch (err) {
					if (isCheckoutRefusedError(err)) {
						return new Response(JSON.stringify({ error: err.message, code: "checkout_refused" }), {
							status: 409,
							headers: { "Content-Type": "application/json" },
						});
					}
					if (isSplitNotPossibleError(err)) {
						ctx.log.warn("Payment provider could not send the vendor split", {
							providerId: provider.id,
							reason: err instanceof Error ? err.message : String(err),
						});
						return new Response(
							JSON.stringify({
								error:
									"This order can't be paid in one checkout right now. Try buying the items separately, or contact the shop.",
								code: "split_not_possible",
							}),
							{ status: 409, headers: { "Content-Type": "application/json" } },
						);
					}
					if (!isCurrencyNotSupportedError(err)) throw err;
					ctx.log.warn("Payment provider refused the cart's currency", {
						providerId: provider.id,
						currency: err.currency,
					});
					return new Response(
						JSON.stringify({
							error: `This shop can't take payments in ${err.currency} right now. Choose another currency, or contact the shop.`,
							code: "currency_not_supported",
							currency: err.currency,
						}),
						{ status: 400, headers: { "Content-Type": "application/json" } },
					);
				}
				// A provider that starts trials with a card check says what it
				// charges; anything else asking for one is a provider bug.
				const cardCheck = checkoutResult.cardCheck;
				if (
					cardCheck &&
					(provider.capabilities?.subscriptionTrials !== "card_check" ||
						!provider.startTrialSubscription ||
						subscriptionTrialPeriodDays <= 0 ||
						!Number.isSafeInteger(cardCheck.amount) ||
						cardCheck.amount <= 0)
				) {
					ctx.log.error("Payment provider asked for a card check it can't use", {
						providerId: provider.id,
						amount: cardCheck.amount,
					});
					return new Response(
						JSON.stringify({ error: `${provider.label} returned an unusable card check` }),
						{ status: 502, headers: { "Content-Type": "application/json" } },
					);
				}
				const snapshot: CheckoutDraftSnapshot = {
					cart: freezeIncludedTax(
						sellerSplits ? { ...startedCart, sellerSplits } : startedCart,
						policy,
					),
					ttlMs: DRAFT_TTL_MS,
					createdAt: new Date().toISOString(),
					providerId: provider.id,
					checkoutReference: checkoutResult.checkoutReference,
					providerSplitRequested: Boolean(allocations?.length),
					...(cardCheck ? { cardCheck: { amount: cardCheck.amount } } : {}),
				};
				if (onPage) {
					if (checkoutResult.kind !== "on_page") {
						return new Response(
							JSON.stringify({ error: `${provider.label} did not return on-page checkout data` }),
							{ status: 502, headers: { "Content-Type": "application/json" } },
						);
					}
					await ctx.kv.set(draftKey(orderDraftId), snapshot);
					reserved = false;
					await recordAttempt(ctx, sessionId, {
						orderDraftId,
						providerId: provider.id,
						kind: "checkout",
						reference: checkoutResult.checkoutReference,
					});
					return new Response(
						JSON.stringify({
							kind: "on_page",
							providerId: provider.id,
							client: checkoutResult.client,
							returnUrl: `${siteUrl}/thank-you/${encodeURIComponent(orderDraftId)}`,
							sessionId: checkoutResult.checkoutReference,
							orderDraftId,
							total: recalculated.total,
							currency: recalculated.currency,
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (checkoutResult.kind !== "redirect" || !checkoutResult.redirectUrl) {
					return new Response(
						JSON.stringify({
							error:
								provider.id === "stripe"
									? "Stripe did not return a hosted URL"
									: `Payment provider "${provider.id}" did not return a hosted URL`,
						}),
						{ status: 502, headers: { "Content-Type": "application/json" } },
					);
				}

				await ctx.kv.set(draftKey(orderDraftId), snapshot);
				reserved = false;
				await recordAttempt(ctx, sessionId, {
					orderDraftId,
					providerId: provider.id,
					kind: "checkout",
					reference: checkoutResult.checkoutReference,
					checkoutUrl: checkoutResult.redirectUrl,
				});

				return new Response(
					JSON.stringify({
						kind: "redirect",
						url: checkoutResult.redirectUrl,
						sessionId: checkoutResult.checkoutReference,
						orderDraftId,
						total: recalculated.total,
						currency: recalculated.currency,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			} finally {
				if (reserved) await releaseCheckoutReservation(ctx, orderDraftId);
			}
		},
	},

	/**
	 * Tells the storefront which checkout flow to render. Lets us keep
	 * all server-side logic out of Astro pages that don't have plugin
	 * context (static islands, etc.). Also saves storefronts from
	 * reading `settings:checkoutMode` directly.
	 */
	"checkout/mode": {
		public: true,
		handler: async (_routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (_routeCtx as unknown as PluginContext)) as PluginContext;
			const mode =
				(await ctx.kv.get<CheckoutMode>("settings:checkoutMode")) ?? DEFAULT_CHECKOUT_MODE;
			return new Response(JSON.stringify({ mode }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		},
	},
};

export type CheckoutDraftSnapshot = {
	cart: CartState;
	ttlMs: number;
	createdAt: string;
	providerId?: string;
	checkoutReference?: string;
	providerSplitRequested?: boolean;
	/** A card-check free trial: what the provider charges to check the card. */
	cardCheck?: { amount: number };
	/** A counter sale (routes/counter.ts); unset for online checkout. */
	channel?: "in_person";
	/** EmDash user id of the staff member who made the counter sale. */
	soldBy?: string;
	soldByName?: string;
};

export function draftKey(orderDraftId: string): string {
	return `${DRAFT_PREFIX}${orderDraftId}`;
}

// re-exports so webhook route can reuse the helpers without reaching in
export { zero };
