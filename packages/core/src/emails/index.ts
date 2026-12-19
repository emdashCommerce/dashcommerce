/**
 * Central re-export for the transactional email module.
 *
 * Phase 15 consolidates all commerce-triggered email composition under
 * `src/emails/*`. Each module exports a pure `compose*()` builder
 * (returning `{ subject, text, html }`) and, where there's a single
 * obvious delivery path, a matching `send*()` that pulls data from
 * `PluginContext` and swallows provider errors via `ctx.log.warn`.
 *
 * Event map:
 *   - order receipt              → routes/webhook.ts (PI + Checkout)
 *   - refund receipt             → routes/webhook.ts (charge.refunded)
 *   - dispute alert (admins)     → orders/dispute.ts (dispute.updated)
 *   - abandoned cart             → abandoned-cart/recover.ts cron
 *   - dunning / payment-failed   → subscriptions/dunning.ts
 *   - subscription renewed       → routes/webhook.ts (Stripe cycle invoice; provider renewal charge)
 *   - subscription started       → subscriptions/create.ts, subscriptions/provider.ts (first customer)
 *   - subscription link          → routes/subscriptions-public.ts (subscriptions/new-link)
 *   - review request             → routes/admin-api.ts (order status → completed)
 *   - vendor invite              → vendors/onboarding.ts
 *   - vendor activated           → routes/webhook.ts (account.updated)
 *   - vendor payout              → routes/webhook.ts (payout.paid)
 *   - vendor settings link       → routes/admin-api.ts (admin/vendors/settings-link)
 *   - vendor new order           → orders/create.ts (beside the receipt)
 *   - vendor application received → routes/vendor-apply.ts
 *   - vendor application approved → vendors/applications.ts (settings link, "approved")
 */

export { composeAbandonedCart } from "./abandoned-cart";
export { composeDisputeAlert, sendDisputeAlert } from "./dispute";
export type { DisputedPayment, DisputedRenewal } from "./dispute";
export { composeDunning } from "./dunning";
export type { ComposedEmail } from "./receipt";
export { composeOrderReceipt, sendOrderReceipt } from "./receipt";
export { composeRefundReceipt, sendRefundReceipt } from "./refund";
export {
	composeReviewRequest,
	sendReviewRequest,
} from "./review-request";
export {
	composeSubscriptionRenewed,
	sendSubscriptionRenewed,
} from "./subscription-renewed";
export { composeSubscriptionLink, sendSubscriptionLink } from "./subscription-link";
export {
	composeSubscriptionStarted,
	sendSubscriptionStartedOnce,
} from "./subscription-started";
export {
	composeVendorActivated,
	composeVendorInvite,
	sendVendorActivated,
	sendVendorInvite,
} from "./vendor-onboarding";
export { composeVendorOrder, sendVendorOrders } from "./vendor-order";
export {
	composeVendorPayout,
	sendVendorPayout,
} from "./vendor-payout";
export { composeVendorSettingsLink, sendVendorSettingsLink } from "./vendor-settings-link";
export { composeSignInLink, sendSignInLink } from "./sign-in-link";
export { composeApplicationReceived, sendApplicationReceived } from "./vendor-application";
