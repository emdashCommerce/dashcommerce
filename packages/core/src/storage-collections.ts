/**
 * Storage collection declarations for the descriptor.
 *
 * emdash gives plugins indexed document collections via `ctx.storage.<name>`.
 * Each collection declares indexed columns (for equality/range queries) and
 * unique indexes (for `putMany` idempotency + lookups).
 *
 * NOTE: `PluginDescriptor.storage` (build-time) only accepts flat string
 * indexes — composite tuples are not supported here (they exist in the
 * runtime `PluginDefinition` shape). We denormalize composites into single
 * indexes and rely on `ctx.storage.*.query({ where })` with compound
 * predicates at the application layer.
 */

import type { PluginDescriptor } from "emdash";

type StorageConfig = NonNullable<PluginDescriptor["storage"]>;

export const DASHCOMMERCE_STORAGE: StorageConfig = {
	orders: {
		indexes: ["customerId", "status", "paymentStatus", "createdAt", "paidAt", "updatedAt"],
		uniqueIndexes: ["stripePaymentIntentId", "orderNumber"],
	},
	order_items: {
		indexes: ["orderId", "productId", "variantId"],
	},
	refunds: {
		indexes: ["orderId", "createdAt", "refundRequestId"],
		uniqueIndexes: ["stripeRefundId"],
	},
	// One unresolved Flutterwave refund dispatch per order.
	refund_dispatches: {
		uniqueIndexes: ["orderId"],
	},
	abandoned_cart_reminders: {
		uniqueIndexes: ["cartLifetime"],
	},
	customers: {
		// stripeCustomerId: customer.subscription.* webhooks find the customer by it.
		indexes: ["userId", "createdAt", "stripeCustomerId"],
		uniqueIndexes: ["email"],
	},
	customer_sessions: {
		indexes: ["customerId", "expiresAt"],
	},
	customer_addresses: {
		indexes: ["customerId"],
	},
	product_variants: {
		indexes: ["productId", "isActive"],
		uniqueIndexes: ["sku"],
	},
	coupons: {
		indexes: ["status", "endsAt", "createdAt"],
		uniqueIndexes: ["code"],
	},
	coupon_usage: {
		indexes: ["couponCode", "customerId", "orderId", "createdAt"],
		// `dedupKey` is a synthetic field of form "${couponCode}:${orderId}".
		// Unique-indexed so we can safely upsert usage rows in
		// concurrent webhook-driven order creations without double-
		// counting. A race between two concurrent orders both inserting
		// for different orderIds is fine (distinct keys); a race between
		// two webhook retries for the *same* order fails the second put
		// with a unique-violation, which the caller treats as success.
		uniqueIndexes: ["dedupKey"],
	},
	shipping_zones: {
		indexes: ["order"],
	},
	shipping_methods: {
		indexes: ["zoneId", "type", "enabled"],
	},
	shipping_classes: {
		uniqueIndexes: ["slug"],
	},
	tax_rates: {
		indexes: ["country", "region", "taxClass", "priority"],
	},
	subscriptions: {
		indexes: ["customerId", "status", "currentPeriodEnd", "createdAt"],
		uniqueIndexes: ["stripeSubscriptionId"],
	},
	subscription_invoices: {
		indexes: ["subscriptionId", "status", "createdAt", "stripePaymentIntentId"],
		uniqueIndexes: ["stripeInvoiceId"],
	},
	subscription_invoice_refunds: {
		indexes: ["invoiceId", "stripePaymentIntentId"],
		uniqueIndexes: ["eventKey"],
	},
	reviews: {
		indexes: ["productId", "status", "createdAt"],
	},
	review_summaries: {
		indexes: ["updatedAt"],
	},
	vendors: {
		indexes: ["email", "onboardingStatus", "createdAt"],
		uniqueIndexes: ["stripeAccountId"],
	},
	vendor_applications: {
		indexes: ["email", "status", "createdAt"],
	},
	vendor_payouts: {
		indexes: ["vendorId", "createdAt"],
		uniqueIndexes: ["stripePayoutId"],
	},
	inventory_ledger: {
		indexes: ["productId", "variantId", "orderId", "createdAt"],
	},
	/**
	 * Live on-hand quantity, one row per product or variant.
	 *
	 * Product `stock_quantity` (and variant `stockQuantity`) is the
	 * merchant-set baseline. Plugin `content.update` on EmDash 1.6 stages
	 * a draft on revisioned collections, so sales cannot write live
	 * content. This collection is additive; existing shops create a row
	 * on first movement from the live content value.
	 *
	 * `rev` and `updatedAt` are indexed so a compare-and-set can guard
	 * the row. `onHand` is not queried.
	 */
	stock_levels: {
		indexes: ["productId", "variantId", "rev", "updatedAt"],
	},
	download_grants: {
		indexes: ["orderId", "customerEmail", "expiresAt"],
	},
	/**
	 * Idempotency log for Stripe webhook deliveries.
	 *
	 * Every verified webhook records its `stripe_event_id` here before
	 * touching any other collection. The unique index makes the second
	 * delivery a no-op insert attempt; the handler treats the conflict
	 * as "already processed" and returns 200 without side effects.
	 *
	 * This is defense in depth on top of the per-resource dedup keys
	 * (stripePaymentIntentId, stripeRefundId, stripePayoutId, etc.):
	 * those protect resource creation, but handler-level event dedup
	 * also prevents re-running operations like dunning emails on
	 * duplicate deliveries.
	 *
	 * Upgrade note (pre-0.6.0 stores): retried webhooks could leave
	 * duplicate `stripeEventId` rows. EmDash 1.7.1 syncs unique indexes
	 * before any non-GET plugin route, and `plugin:activate` does not
	 * run again for an already-installed plugin, so DashCommerce cannot
	 * delete those rows at boot. If index creation fails, every cart
	 * POST answers 503 STORAGE_INDEXES_NOT_READY. Deduplicate in SQL
	 * first (see packages/core/README.md, "Upgrading to 0.6.x").
	 */
	stripe_events: {
		indexes: ["type", "createdAt"],
		uniqueIndexes: ["stripeEventId"],
	},
	/**
	 * Outbox for authorised extensions (print-on-demand and similar).
	 *
	 * Core writes `order.paid`, `order.cancelled` and `order.refunded`
	 * with a stable `eventId`. A unique index makes a second write for
	 * the same business event a no-op. Extensions poll
	 * `GET /extension/events` with a shared-secret header.
	 */
	integration_events: {
		indexes: ["orderId", "type", "createdAt"],
		uniqueIndexes: ["eventId"],
	},
	/**
	 * Skins uploaded in the admin (Appearance), one row per skin id:
	 * `{ id, manifest, css, hash, size, uploadedAt, uploadedBy? }`. The row
	 * id is the skin id; an upload with an existing id replaces it after
	 * validation. `css` is the postcss re-serialised text, the only CSS
	 * served. Built-in skins are not stored here.
	 */
	skins: {
		indexes: ["uploadedAt"],
		uniqueIndexes: ["id"],
	},
};
