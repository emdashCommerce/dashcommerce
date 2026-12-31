/**
 * DashCommerce — core type surface.
 *
 * All entities — products, variants, carts, orders, customers, coupons,
 * shipping, tax, subscriptions, reviews, vendors, inventory, downloads —
 * are defined here. These types are used in:
 *
 *   - plugin storage collection row shapes (`ctx.storage.<col>.put(id, T)`)
 *   - route input/output shapes
 *   - admin React UI
 *   - storefront Astro component props
 *
 * Keep this file free of runtime imports beyond `./money`.
 */

import type { CurrencyCode, Money } from "./money";

export type { CurrencyCode, Money };

// ────────────────────────────────────────────────────────────────────────────
// Generic
// ────────────────────────────────────────────────────────────────────────────

export type CountryCode = string; // ISO 3166-1 alpha-2
export type RegionCode = string; // subdivision code (ISO 3166-2 part)

export type IsoDateTime = string; // ISO 8601 UTC

export interface Address {
	firstName: string;
	lastName: string;
	company?: string;
	line1: string;
	line2?: string;
	city: string;
	region: string;
	postalCode: string;
	country: CountryCode;
	phone?: string;
}

// ────────────────────────────────────────────────────────────────────────────
// Product (host content collection rows)
// ────────────────────────────────────────────────────────────────────────────

export type ProductType = "simple" | "variable" | "grouped" | "external" | "subscription";

export type StockStatus = "instock" | "outofstock" | "onbackorder";
export type BackorderPolicy = "no" | "yes" | "notify";

export interface PriceEntry {
	amount: number; // minor units
	compareAtAmount?: number; // strikethrough price
}

/** Keyed by currency code, e.g. `{ USD: { amount: 1999 }, EUR: { amount: 1899 } }` */
export type PriceMap = Record<CurrencyCode, PriceEntry>;

export interface DownloadableFile {
	name: string;
	/** emdash media id. Preferred when the file is stored in emdash storage. */
	mediaId?: string;
	/** External URL (CDN, S3, etc). Mutually exclusive with mediaId. */
	url?: string;
	fileSizeBytes?: number;
}

export interface SubscriptionConfig {
	interval: "day" | "week" | "month" | "year";
	intervalCount: number;
	trialDays?: number;
	/** Stripe Price id if pre-provisioned in Stripe; otherwise we create a Price at checkout. */
	stripePriceId?: string;
}

/**
 * Product fields written to the host's `products` content collection's
 * `data` object. The base emdash content fields (id/slug/status/createdAt…)
 * live on the content item envelope.
 */
export interface ProductFields {
	title: string;
	type: ProductType;
	prices: PriceMap;
	sku: string;
	manageStock: boolean;
	stockQuantity: number | null;
	stockStatus: StockStatus;
	backorders: BackorderPolicy;
	lowStockThreshold: number | null;
	belowThresholdAt: IsoDateTime | null; // set when stock first crosses below threshold
	weightGrams: number | null;
	taxClass: string; // references ShippingClass.slug
	shippingClassSlug: string | null;
	featured: boolean;
	isDownloadable: boolean;
	isVirtual: boolean;
	downloadableFiles?: DownloadableFile[];
	vendorId?: string;
	subscriptionConfig?: SubscriptionConfig;
	// grouped
	childProductIds?: string[];
	// external
	productUrl?: string;
	buttonText?: string;
}

// ────────────────────────────────────────────────────────────────────────────
// Product variants (plugin storage collection `product_variants`)
// ────────────────────────────────────────────────────────────────────────────

export interface ProductVariant {
	id: string;
	productId: string;
	sku: string;
	prices: PriceMap;
	stockQuantity: number | null;
	weightGrams: number | null;
	/** e.g. `{ size: "M", color: "red" }` */
	attributes: Record<string, string>;
	imageMediaId?: string;
	/** Remote image URL (CDN, Printify, etc). Used when there is no emdash media id. */
	imageUrl?: string;
	isActive: boolean;
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Cart (KV-backed, session-scoped)
// ────────────────────────────────────────────────────────────────────────────

export interface CartLineItem {
	lineId: string; // stable within cart
	productId: string;
	variantId?: string;
	quantity: number;
	unitPrice: Money; // resolved server-side per cart.currency
	lineSubtotal: Money;
	title: string;
	/** The variant's SKU, or the product's own. Set at checkout, for the order. */
	sku?: string;
	/** The variant's options, e.g. `{ size: "M" }`. Set at checkout, for the order. */
	attributes?: Record<string, string>;
	imageMediaId?: string;
	isDigital: boolean;
	vendorId?: string;
	subscriptionConfig?: SubscriptionConfig;
	shippingClassSlug?: string | null;
	weightGrams?: number | null;
}

export interface AppliedCoupon {
	code: string;
	discountAmount: Money;
	freeShipping: boolean;
	/** The vendor who owns the coupon, on a marketplace. Unset for the platform's own. */
	vendorId?: string;
	/**
	 * What the coupon takes off each line, in minor units by line id; lines it
	 * takes nothing off are left out. Adds up to `discountAmount`. Worked out
	 * again from the coupon record whenever the cart changes and at checkout.
	 */
	lineDiscounts?: Record<string, number>;
}

export interface TaxLine {
	label: string;
	amount: Money;
	rate: number; // percentage
}

/** Server-established tax treatment persisted with a cart and copied to its order. */
export interface InclusiveTaxDetails {
	/** Percentage. For a table with several rates, the listed rates added together. */
	rate: number;
	label?: string;
	/**
	 * "store" when the shop's own settings say its prices include tax. The tax
	 * is then worked out afresh from the settings on every recalculation. Absent
	 * for a trusted integration's quote, which is kept as supplied.
	 */
	source?: "store";
	/**
	 * Server-side only, on a checkout draft (never on a cart response or an order):
	 * the tax policy the shopper was quoted under, so settlement works out the tax
	 * from the final address with it and not with whatever the settings are by then.
	 */
	frozen?: FrozenTaxPolicy;
}

/** The inclusive-tax policy as it stood when checkout began. */
export interface FrozenTaxPolicy {
	mode: "flat" | "table";
	flatPercent: number;
	/** The shop-wide "apply tax to shipping" setting. */
	freightAll: boolean;
	/** The whole tax table (table mode); the final address picks from it. */
	rates: TaxRate[];
}

/** One vendor's shipping fee on a cart or order. The name is shown to the shopper. */
export interface VendorShippingFee {
	vendorId: string;
	vendorName: string;
	amount: Money;
}

export interface CartState {
	sessionId: string;
	userId?: string;
	currency: CurrencyCode;
	items: CartLineItem[];
	coupons: AppliedCoupon[];
	shippingAddress?: Address;
	billingAddress?: Address;
	/** `pickup` is set (possibly empty) when the chosen method is local pickup. */
	shippingMethod?: {
		id: string;
		label: string;
		amount: Money;
		pickup?: PickupDetails;
		/** From the stored method, read again at checkout. */
		payOnDelivery?: boolean;
	};
	/**
	 * What each vendor charges to ship their physical lines to the cart's
	 * country. Refreshed from the vendor records by `refreshVendorShipping`;
	 * `shippingTotal` is these plus the platform's `shippingMethod`.
	 */
	vendorShipping?: VendorShippingFee[];
	/** Physical lines whose vendor does not ship to the cart's country. */
	unshippableLineIds?: string[];
	/**
	 * How the payment is divided between the sellers. Only on the snapshot
	 * checkout keeps for the order; a stored cart's copy is never read.
	 */
	sellerSplits?: SellerSplit[];
	/**
	 * When this checkout attempt started. Only on the snapshot checkout keeps
	 * for the order, so a late payment for a replaced attempt can be spotted.
	 */
	checkoutStartedAt?: IsoDateTime;
	taxLines: TaxLine[];
	subtotal: Money;
	discountTotal: Money;
	shippingTotal: Money;
	taxTotal: Money;
	total: Money;
	inclusiveTax?: InclusiveTaxDetails;
	customerEmail?: string; // set when user hits checkout email step
	notes?: string;
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
	abandonedEmailSentAt?: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Order + order items + refunds (plugin storage)
// ────────────────────────────────────────────────────────────────────────────

export type OrderStatus =
	| "pending"
	| "processing"
	| "on-hold"
	| "completed"
	| "cancelled"
	| "refunded"
	| "partially-refunded"
	| "failed";

export type PaymentStatus = "pending" | "paid" | "failed" | "refunded" | "partially-refunded";

/** Where an order was taken: the online shop or a counter sale. */
export type OrderChannel = "online" | "in_person";

export interface VendorSplit {
	vendorId: string;
	stripeAccountId: string;
	amount: Money; // vendor's portion
	platformFee: Money; // our cut
	stripeTransferId?: string;
	stripePaymentIntentId?: string; // when multi-PI model is used
}

/**
 * One seller's part of an order: a vendor's lines, or the platform's own.
 * The sellers' `itemsSubtotal − discount + shipping + tax` add up to the
 * amount charged.
 */
export interface SellerSplit {
	/** Unset for the platform's own lines. */
	vendorId?: string;
	itemsSubtotal: Money;
	/** This seller's part of the cart's discounts. */
	discount: Money;
	shipping: Money;
	/**
	 * Tax added on top for this seller. Zero when prices include tax, and when
	 * Stripe Tax works the tax out after core has divided the payment.
	 */
	tax: Money;
	platformFeePercent: number;
	/** `platformFeePercent` of `itemsSubtotal − discount`. Zero for the platform. */
	platformFee: Money;
	/** `itemsSubtotal − discount + shipping + tax − platformFee`. Zero for the platform. */
	vendorAmount: Money;
	/** The vendor's payout account with the provider that took the payment. */
	accountReference?: string;
	/** The provider's transfer to that account, once known. */
	transferId?: string;
}

/**
 * A dispute (chargeback) on an order's payment, as the provider reported it.
 * The merchant answers it in the provider's dashboard.
 */
export interface OrderDispute {
	providerId: string;
	providerDisputeId: string;
	status: "open" | "won" | "lost";
	amount: Money;
	/** The provider's display name (e.g. "Paystack"), for the admin. */
	providerLabel?: string;
	reason?: string;
	/** When the merchant must answer by, if the provider said. */
	dueAt?: IsoDateTime;
	/**
	 * True while the admins' alert email has failed to send. The webhook then
	 * asks the provider to retry, and the next event for the dispute sends it.
	 */
	alertPending?: boolean;
	openedAt: IsoDateTime;
	updatedAt: IsoDateTime;
}

/** One vendor's share of a split payment, as the provider settled it. */
export interface OrderProviderSplitAllocation {
	/** Matched vendor, when core can resolve the provider account reference. */
	vendorId?: string;
	accountReference: string;
	amount: Money;
}

/**
 * Provider-reported settlement of a split payment, stored for reconciliation.
 * This never changes the shares core computed; it records what the provider
 * says each account actually earned, plus its fee and the platform remainder.
 */
export interface OrderProviderSplit {
	providerId: string;
	allocations: OrderProviderSplitAllocation[];
	platformRemainder?: Money;
	providerFee?: Money;
	capturedAt: IsoDateTime;
}

export interface Order {
	id: string;
	orderNumber: string; // human-facing, zero-padded incrementing
	status: OrderStatus;
	paymentStatus: PaymentStatus;
	customerId: string;
	customerEmail: string;
	currency: CurrencyCode;
	billingAddress: Address;
	shippingAddress: Address;
	shippingMethodId?: string;
	shippingMethodLabel?: string;
	/** The vendors' part of `shippingTotal`; the rest is the platform's method. */
	vendorShipping?: VendorShippingFee[];
	/**
	 * Set when the customer chose local pickup: where and when to collect.
	 * The shipping address is then only the country used to pick the zone.
	 */
	pickup?: PickupDetails;
	subtotal: Money;
	discountTotal: Money;
	shippingTotal: Money;
	taxTotal: Money;
	total: Money;
	inclusiveTax?: InclusiveTaxDetails;
	paidTotal: Money;
	refundedTotal: Money;
	taxLines: TaxLine[];
	couponCodes: string[];
	/** @deprecated Never written. Read `sellerSplits`. */
	vendorSplits?: VendorSplit[];
	/** What each seller was due when the payment was started. Set when a vendor has lines. */
	sellerSplits?: SellerSplit[];
	/** Checkout sent split allocations to the payment provider. */
	providerSplitRequested?: boolean;
	/** Provider-reported settlement of a split payment, for reconciliation. */
	providerSplits?: OrderProviderSplit;
	/** Disputes (chargebacks) the payment provider reported on this order. */
	disputes?: OrderDispute[];
	subscriptionIds?: string[];
	/**
	 * `in_person` for a counter sale taken in the admin. Unset means the
	 * online shop, matching rows written before counter sales existed.
	 */
	channel?: OrderChannel;
	/** EmDash user id of the staff member who made a counter sale. */
	soldBy?: string;
	/** That staff member's name, or email when they have no name, at the time of the sale. */
	soldByName?: string;
	stripePaymentIntentId: string; // unique — Stripe PaymentIntent id
	/**
	 * Gateway that captured this payment. Unset means Stripe, matching
	 * existing rows written before PaymentProvider existed.
	 */
	providerId?: string;
	/**
	 * Captured payment id used for refunds. Unset means
	 * `stripePaymentIntentId` (never a Checkout Session id).
	 */
	paymentReference?: string;
	/** Hosted checkout session / access-code reference, when applicable. */
	checkoutReference?: string;
	stripeCustomerId?: string;
	stripeChargeId?: string;
	paymentMethodType?: string; // card, link, applepay, …
	customerNote?: string;
	metadata?: Record<string, unknown>;
	ipAddress?: string;
	userAgent?: string;
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
	paidAt?: IsoDateTime;
	completedAt?: IsoDateTime;
	cancelledAt?: IsoDateTime;
	/** Set when the merchant or an extension marks the order fulfilled. */
	tracking?: OrderTracking;
}

/** Shipment tracking stored on the order when it is marked fulfilled. */
export interface OrderTracking {
	carrier?: string;
	trackingNumber?: string;
	trackingUrl?: string;
	shippedAt?: IsoDateTime;
}

export interface OrderItem {
	id: string;
	orderId: string;
	productId: string;
	variantId?: string;
	sku: string;
	name: string;
	attributes?: Record<string, string>;
	quantity: number;
	unitPrice: Money;
	lineSubtotal: Money;
	discountAmount: Money;
	taxAmount: Money;
	total: Money;
	isDigital: boolean;
	vendorId?: string;
	subscriptionConfig?: SubscriptionConfig;
}

export interface Refund {
	id: string;
	orderId: string;
	amount: Money;
	reason?: string;
	status: "pending" | "succeeded" | "failed";
	stripeRefundId: string; // unique
	/** Caller-supplied refund attempt id used as the provider idempotency key. */
	refundRequestId?: string;
	lineItemRefunds?: Array<{
		orderItemId: string;
		quantity: number;
		amount: Money;
	}>;
	restocked: boolean;
	/**
	 * The order's status when this refund was recorded. If every refund on
	 * the order later fails, the order goes back to the status its first
	 * refund recorded.
	 */
	orderStatusBefore?: OrderStatus;
	createdAt: IsoDateTime;
	createdByUserId?: string;
}

// ────────────────────────────────────────────────────────────────────────────
// Customers
// ────────────────────────────────────────────────────────────────────────────

export interface Customer {
	id: string;
	email: string; // unique
	firstName?: string;
	lastName?: string;
	phone?: string;
	userId?: string; // link to emdash user
	stripeCustomerId?: string;
	defaultBillingAddressId?: string;
	defaultShippingAddressId?: string;
	ordersCount: number;
	/** Total spent keyed by currency, in minor units. */
	totalSpent: Record<CurrencyCode, number>;
	acceptsMarketing: boolean;
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
	/** Set the first time the buyer signs in to a store account. */
	accountCreatedAt?: IsoDateTime;
	lastSignInAt?: IsoDateTime;
}

/** A signed-in buyer's browser (plugin storage `customer_sessions`). The id is the SHA-256 of the cookie value. */
export interface CustomerSession {
	id: string;
	customerId: string;
	createdAt: IsoDateTime;
	expiresAt: IsoDateTime;
}

export interface CustomerAddress extends Address {
	id: string;
	customerId: string;
	isDefaultBilling?: boolean;
	isDefaultShipping?: boolean;
}

// ────────────────────────────────────────────────────────────────────────────
// Coupons
// ────────────────────────────────────────────────────────────────────────────

export type DiscountType =
	| "percent_cart"
	| "fixed_cart"
	| "percent_product"
	| "fixed_product"
	| "free_shipping";

export interface Coupon {
	id: string;
	code: string; // unique, case-insensitive on input
	/**
	 * The vendor who owns the coupon; unset means the platform. On a
	 * marketplace a coupon discounts only its owner's lines and frees only its
	 * owner's shipping, so the owner bears it.
	 */
	vendorId?: string;
	description?: string;
	discountType: DiscountType;
	discountValue: number; // percent (0-100) or minor units
	/** Required for `fixed_*` types; must match cart currency to apply. */
	currency?: CurrencyCode;
	status: "active" | "inactive";
	startsAt?: IsoDateTime;
	endsAt?: IsoDateTime;
	minAmount?: Money;
	maxAmount?: Money;
	includedProductIds?: string[];
	excludedProductIds?: string[];
	includedCategorySlugs?: string[];
	excludedCategorySlugs?: string[];
	excludeSaleItems: boolean;
	usageLimit?: number; // global cap
	usageLimitPerCustomer?: number;
	usageCount: number;
	individualUse: boolean; // if true, cannot combine with other coupons
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
}

export interface CouponUsage {
	id: string;
	/**
	 * Synthetic `${couponCode}:${orderId}` — unique-indexed on the
	 * `coupon_usage` storage collection so concurrent webhook retries
	 * for the same order don't double-count. See `orders/create.ts`.
	 */
	dedupKey: string;
	couponCode: string;
	customerId?: string;
	orderId: string;
	discountAmount: Money;
	createdAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Shipping
// ────────────────────────────────────────────────────────────────────────────

/**
 * Where a zone delivers. With none of `regions`, `postcodes` or `areas` it
 * covers the whole country; with more than one, an address must match one
 * of each.
 */
export interface ShippingZoneLocation {
	country: CountryCode;
	regions?: RegionCode[];
	/**
	 * Postcode prefixes (`00100`, `SW1`), same-length digit ranges
	 * (`1000-1999`) or outward codes (`SW1 `), stored upper-case. See
	 * `shipping/postcodes`.
	 */
	postcodes?: string[];
	/**
	 * Towns, districts or estates delivered to (`Westlands`, `Lekki`),
	 * matched against the address's `city` without case, accents or extra
	 * spaces. See `shipping/areas`.
	 */
	areas?: string[];
}

export interface ShippingZone {
	id: string;
	name: string;
	locations: ShippingZoneLocation[];
	order: number;
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
}

/**
 * What a shopper needs to collect a local pickup order. All plain text,
 * set by the merchant on the shipping method.
 */
export interface PickupDetails {
	/** Where to collect, e.g. the shop's street address. */
	location?: string;
	/** Directions or instructions, e.g. "Ask at the front desk". */
	instructions?: string;
	/** Opening hours, e.g. "Mon–Sat 9am–5pm". */
	hours?: string;
}

export type ShippingMethodType = "flat_rate" | "free_shipping" | "local_pickup" | "weight_based";

export type ShippingMethodConfig =
	| {
			type: "flat_rate";
			amount: Money;
			/** Optional per-shipping-class overrides. */
			shippingClassRates?: Record<string, Money>;
	  }
	| {
			type: "free_shipping";
			minimumAmount?: Money;
			requiresCoupon?: boolean;
	  }
	| { type: "local_pickup"; amount?: Money; pickup?: PickupDetails }
	| {
			type: "weight_based";
			currency: CurrencyCode;
			base: Money;
			/** Additional minor units per gram. */
			perGram: number;
	  };

export interface ShippingMethod {
	id: string;
	zoneId: string;
	type: ShippingMethodType;
	title: string;
	enabled: boolean;
	config: ShippingMethodConfig;
	order: number;
	/** The shopper may pay whoever hands the order over. */
	payOnDelivery?: boolean;
}

export interface ShippingClass {
	id: string;
	slug: string; // unique
	name: string;
	description?: string;
}

export interface ShippingRateOption {
	methodId: string;
	label: string;
	amount: Money;
	deliveryEstimate?: string;
	/** Set (possibly empty) when the option is local pickup. */
	pickup?: PickupDetails;
	/** The shopper may pay whoever hands the order over. */
	payOnDelivery?: boolean;
}

// ────────────────────────────────────────────────────────────────────────────
// Tax
// ────────────────────────────────────────────────────────────────────────────

export type TaxMode = "flat" | "table" | "stripe_tax";

export interface TaxRate {
	id: string;
	country: CountryCode;
	region?: RegionCode;
	postalCode?: string; // prefix or exact
	taxClass: string; // default "standard"
	rate: number; // percentage
	name: string;
	compound: boolean;
	appliesToShipping: boolean;
	priority: number; // lower runs first
}

// ────────────────────────────────────────────────────────────────────────────
// Subscriptions
// ────────────────────────────────────────────────────────────────────────────

export type SubscriptionStatus =
	| "active"
	| "trialing"
	| "past_due"
	| "canceled"
	| "unpaid"
	| "incomplete"
	| "incomplete_expired"
	| "paused";

export interface Subscription {
	id: string;
	/**
	 * Provider subscription id. Unique. Stripe uses `sub_…`; Flutterwave
	 * uses the payment plan id, because DashCommerce creates one plan per
	 * subscription. The field name is legacy.
	 */
	stripeSubscriptionId: string;
	/** Gateway that owns this subscription. Unset means Stripe. */
	providerId?: string;
	/**
	 * The provider's raw subscription/plan id, without the storage prefix.
	 * Provider-managed rows store `${providerId}:${id}` in
	 * `stripeSubscriptionId` so two providers cannot collide on a numeric id.
	 */
	providerSubscriptionId?: string;
	/**
	 * The provider's own id for the subscription, when it differs from
	 * `providerSubscriptionId` (Paystack: the `SUB_…` code; core stores the
	 * plan code as the id).
	 */
	providerSubscriptionRef?: string;
	/**
	 * A token the provider needs, with the ref, to change the subscription
	 * (Paystack: the `email_token`). Server-side only: admin and storefront
	 * responses leave it out.
	 */
	providerSubscriptionToken?: string;
	customerId: string;
	productId: string;
	variantId?: string;
	status: SubscriptionStatus;
	currency: CurrencyCode;
	unitAmount: Money;
	quantity: number;
	/**
	 * What each period charges, everything included: the items, their tax
	 * and shipping. Unset on rows saved before it was recorded; read it with
	 * `renewalAmountOf`, which falls back to `unitAmount × quantity`.
	 */
	renewalAmount?: Money;
	interval: "day" | "week" | "month" | "year";
	intervalCount: number;
	trialEndsAt?: IsoDateTime;
	currentPeriodStart: IsoDateTime;
	currentPeriodEnd: IsoDateTime;
	cancelAtPeriodEnd: boolean;
	canceledAt?: IsoDateTime;
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
}

export interface SubscriptionInvoice {
	id: string;
	/**
	 * Provider invoice/charge id. Unique. Stripe uses `in_…`; Flutterwave
	 * uses the recurring transaction id. The field name is legacy.
	 */
	stripeInvoiceId: string;
	/** Gateway that owns this invoice. Unset means Stripe. */
	providerId?: string;
	/** The provider's raw invoice/charge id, without the storage prefix. */
	providerInvoiceId?: string;
	stripePaymentIntentId?: string;
	subscriptionId: string;
	amount: Money;
	status: "draft" | "open" | "paid" | "uncollectible" | "void";
	paidAt?: IsoDateTime;
	/** Billing period granted by this provider-managed invoice. */
	periodStart?: IsoDateTime;
	periodEnd?: IsoDateTime;
	attemptCount: number;
	/**
	 * Disputes on this renewal charge. Renewals have no order, so a dispute
	 * on one is recorded here and alerted, but never counted as an order
	 * refund.
	 */
	disputes?: OrderDispute[];
	createdAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Reviews
// ────────────────────────────────────────────────────────────────────────────

export type ReviewStatus = "pending" | "approved" | "rejected" | "spam";

export interface Review {
	id: string;
	productId: string;
	customerId?: string;
	customerEmail?: string;
	customerName: string;
	rating: number; // integer 1-5
	title?: string;
	body: string;
	status: ReviewStatus;
	verifiedPurchase: boolean;
	createdAt: IsoDateTime;
	moderatedAt?: IsoDateTime;
	moderatedByUserId?: string;
}

export interface ReviewSummary {
	productId: string;
	averageRating: number;
	count: number;
	distribution: Record<1 | 2 | 3 | 4 | 5, number>;
	updatedAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Vendors (Stripe Connect)
// ────────────────────────────────────────────────────────────────────────────

/**
 * A vendor's payout account at one payment provider. Flutterwave uses a
 * collection subaccount (`RS_...`); Stripe keeps using `stripeAccountId`.
 * The account reference is provider-owned and never a secret.
 */
export interface VendorPaymentAccount {
	accountReference: string;
	status: "active" | "pending" | "disabled";
	/** Account holder name returned by the provider's account resolution. */
	accountName?: string;
	/** False when the provider created the account but has not verified it. */
	verified?: boolean;
	bankName?: string;
	bankCode?: string;
	/** ISO-2 country of the payout account. */
	country?: string;
	/** Last four digits, never the full account number. */
	maskedAccountNumber?: string;
	/** Settlement currency, when the provider ties the account to one. */
	currency?: CurrencyCode;
	/** Human label for the admin, e.g. the bank name. */
	label?: string;
	/** Provider-specific extras, e.g. the numeric subaccount id. */
	metadata?: Record<string, string>;
	createdAt?: IsoDateTime;
	updatedAt: IsoDateTime;
}

export interface VendorShippingRule {
	/** ISO-2 countries this rule covers. */
	countries: string[];
	/** One fee per order, per currency, in minor units. */
	fee: Record<CurrencyCode, number>;
}

export interface Vendor {
	id: string;
	/**
	 * Stripe Connect account id (`acct_…`). Absent for vendors paid through a
	 * different provider. The unique index treats a missing field as NULL, so
	 * any number of non-Stripe vendors can exist; two vendors cannot share an
	 * `acct_…`.
	 */
	stripeAccountId?: string;
	name: string;
	email: string;
	onboardingStatus: "pending" | "active" | "restricted";
	/**
	 * ISO-2 country the vendor is paid in. Chosen before their payout account
	 * is created and checked against what the provider can pay. Unset on
	 * vendors onboarded before it was recorded.
	 */
	payoutCountry?: string;
	/** Set by the operator to stop this vendor's products being sold. */
	suspended?: boolean;
	/**
	 * Part of what the vendor's settings link signs. Sending a new link
	 * replaces it, which ends every link sent before.
	 */
	settingsLinkNonce?: string;
	/**
	 * Where the vendor ships their physical products and what one order
	 * costs. A country appears in at most one rule; a country in none is not
	 * shipped to.
	 */
	shippingRules?: VendorShippingRule[];
	platformFeePercent: number; // override of global setting; 0-100
	detailsSubmitted: boolean;
	chargesEnabled: boolean;
	payoutsEnabled: boolean;
	/**
	 * Payout accounts for providers other than Stripe, keyed by provider id.
	 * Stripe Connect keeps its own fields above.
	 */
	paymentAccounts?: Record<string, VendorPaymentAccount>;
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
}

/**
 * Someone asking to sell on the marketplace. Kept apart from vendors: an
 * application becomes a vendor only when it is approved.
 */
export interface VendorApplication {
	id: string;
	shopName: string;
	/** Trimmed and lowercased. */
	email: string;
	/** ISO-2. Unset when the provider could not be asked where it pays. */
	payoutCountry?: string;
	/** What they sell, in their words. */
	sells: string;
	/** An http(s) link to their work: a site or a social page. */
	website: string;
	status: "pending" | "approved" | "declined";
	/** The vendor approval created. */
	vendorId?: string;
	/** Whether the approval email reached the mail transport. */
	linkEmailed?: boolean;
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
}

export interface VendorPayout {
	id: string;
	vendorId: string;
	stripePayoutId: string; // unique
	amount: Money;
	status: string; // Stripe payout.status
	arrivalDate: IsoDateTime;
	createdAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Inventory
// ────────────────────────────────────────────────────────────────────────────

export type InventoryLedgerReason =
	| "order_paid"
	| "order_cancelled"
	| "refund"
	| "admin_adjustment"
	| "initial_stock"
	| "restock"
	| "refund_failed";

export interface InventoryLedgerEntry {
	id: string;
	productId: string;
	variantId?: string;
	delta: number; // negative = decrement
	newStockLevel: number;
	reason: InventoryLedgerReason;
	orderId?: string;
	refundId?: string;
	userId?: string;
	note?: string;
	createdAt: IsoDateTime;
}

/**
 * Live stock row in plugin storage (`stock_levels`).
 *
 * `baseline` is the product's published `stock_quantity` (or the
 * variant's `stockQuantity`) when this row was last created or reset.
 * While that content value still equals `baseline`, `onHand` is the
 * available stock. A published edit of the content value is a reset.
 */
export interface StockLevel {
	productId: string;
	variantId?: string;
	onHand: number;
	baseline: number;
	/**
	 * Content `updatedAt` / `_rev` (or variant `updatedAt`) when this
	 * baseline was accepted. A write carrying an older stamp cannot
	 * replace a newer published baseline.
	 */
	baselineAt?: IsoDateTime | null;
	belowThresholdAt?: IsoDateTime | null;
	/** Bumped on every write; used as an `updateIf` guard when present. */
	rev?: number;
	updatedAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Digital download grants
// ────────────────────────────────────────────────────────────────────────────

export interface DownloadGrant {
	id: string;
	orderId: string;
	orderItemId: string;
	productId: string;
	customerEmail: string;
	fileIndex: number;
	fileName: string;
	mediaId?: string;
	externalUrl?: string;
	maxUses: number;
	usesCount: number;
	expiresAt: IsoDateTime;
	createdAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Stripe event dedup log (plugin storage)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Idempotency record for a Stripe webhook delivery. Written once per
 * `event.id` before any side-effectful handler runs. Subsequent deliveries
 * of the same event hit a unique-violation on put and are treated as
 * no-ops.
 */
export interface StripeEventRecord {
	id: string;
	stripeEventId: string;
	type: string;
	createdAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Integration outbox (plugin storage)
// ────────────────────────────────────────────────────────────────────────────

export type IntegrationEventType = "order.paid" | "order.cancelled" | "order.refunded";

/**
 * Idempotent outbox row for authorised extensions (print-on-demand, etc).
 * `eventId` is the unique business key; `id` is the storage row id.
 */
export interface IntegrationEvent {
	id: string;
	eventId: string;
	type: IntegrationEventType;
	orderId: string;
	payload: Record<string, unknown>;
	createdAt: IsoDateTime;
}

// ────────────────────────────────────────────────────────────────────────────
// Stock soft-lock (KV, keyed `lock:{orderDraftId}`)
// ────────────────────────────────────────────────────────────────────────────

export interface StockLockEntry {
	productId: string;
	variantId?: string;
	quantity: number;
}

export interface StockLock {
	orderDraftId: string;
	sessionId: string;
	stripePaymentIntentId?: string;
	entries: StockLockEntry[];
	expiresAt: IsoDateTime;
	createdAt: IsoDateTime;
}
