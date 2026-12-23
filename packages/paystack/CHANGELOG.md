# @dashcommerce/paystack

## 0.3.1

### Patch Changes

- [#255](https://github.com/emdashCommerce/dashcommerce/pull/255) [`439d4fb`](https://github.com/emdashCommerce/dashcommerce/commit/439d4fbce660fddb2741bdc528b5c4785d697424) Thanks [@moset15](https://github.com/moset15)! - The README and the secret key's help text in Settings now say that Paystack can't cancel an earlier checkout, and suggest setting Payment Session Timeout in the Paystack dashboard (for example 30 minutes) to limit how long an abandoned checkout can still be paid.

## 0.3.0

### Minor Changes

- [#159](https://github.com/emdashCommerce/dashcommerce/pull/159) [`07821dd`](https://github.com/emdashCommerce/dashcommerce/commit/07821dd6261cf3ec509310e7181472b91a6fd5d7) Thanks [@moset15](https://github.com/moset15)! - Disputes (chargebacks) from any payment provider.

  - New normalised event `dispute.updated` (`providerDisputeId`, `paymentReference`, `status` of `open`, `won` or `lost`, `amount`, `currency`, optional `reason` and `dueAt`). The Stripe adapter maps `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed`; the Paystack adapter maps `charge.dispute.create`, `charge.dispute.remind` and `charge.dispute.resolve`.
  - Core finds the order by payment reference (only when the same provider took the payment) and records the dispute on the order's new optional `disputes` field. Existing orders are unaffected.
  - The first time core sees a dispute, it emails the store's admin users once, with the amount, the deadline (in the shop's time zone when its country has only one, otherwise UTC, with the time left) and where to answer it (the provider's dashboard), and warns not to ship while it's open. If the email fails, the dispute is kept marked `alertPending` and the webhook answers 500, so the provider's retry (or any later event for the dispute) sends it.
  - A lost dispute counts like a refund: a succeeded refund with the reason "Dispute lost", capped at what is still refundable, and the order's totals and statuses are worked out again. The customer gets no refund email; extensions get the usual `order.refunded` event, with the `providerDisputeId`. The order's totals are written first, with the amount counted for the dispute, then the refund row, so a retry after a failure in between adds the row without counting the loss twice. A won dispute leaves the totals alone; a lost dispute that later turns won stops counting.
  - A dispute on a subscription renewal is recorded on the renewal's invoice and alerted, without counting against any order. For Stripe, core asks which invoice the disputed PaymentIntent paid (`/v1/invoice_payments`, or the PaymentIntent's `invoice` on API versions before 2025-03-31); a dispute on a subscription's first payment is recorded on its checkout order, which is stored under the subscription id, including one that arrives before the order is created.
  - A dispute that arrives before its order (Stripe can send `charge.dispute.created` before `checkout.session.completed`) is kept for up to seven days and applied once the order is created.
  - A lost dispute on a payment split with vendors is flagged on the admin order page; vendor shares are not clawed back automatically.
  - The admin order page shows a Disputes card, with "Don't ship until this is resolved" while one is open, and asks for confirmation before marking such an order completed.
  - The payment provider conformance kit accepts `dispute.updated` and checks its shape; Paystack's conformance tests now also run against a dispute webhook.
  - Paystack documents the dispute events but not their payload, so the adapter reads them defensively: an event missing the dispute id, the transaction reference, the amount or a known resolution is left unhandled. Paystack sends no event id, so the event name, dispute id and outcome stand in for one.

- [#172](https://github.com/emdashCommerce/dashcommerce/pull/172) [`429af83`](https://github.com/emdashCommerce/dashcommerce/commit/429af839b5b9af8ccf862a0cc791047404290012) Thanks [@moset15](https://github.com/moset15)! - Counter sales with Paystack: an M-PESA prompt on the customer's phone (KES), Pay on their phone through Paystack's own checkout page (any currency the account takes, with vendor splits), and card terminals through payment requests (NGN, GHS, ZAR, USD). `paymentrequest.success` creates the order for a terminal sale, and a terminal sale's refund is refused with a pointer to the Paystack dashboard. A declined charge now shows Paystack's own reason.

- [#185](https://github.com/emdashCommerce/dashcommerce/pull/185) [`482fa8b`](https://github.com/emdashCommerce/dashcommerce/commit/482fa8bdbaf4d3952848dd2b775fb8fa9302c776) Thanks [@moset15](https://github.com/moset15)! - Free trials on Paystack subscriptions. A subscription with a trial is no longer refused: checkout takes a card-only check (KES 10, NGN 100, GHS 1, ZAR 5 or USD 2) with no plan, then the card is subscribed to the plan with `start_date` at the trial's end, and core refunds the check. Paystack keeps its fee on the refund. A card Paystack can't charge again can't start a trial. While nothing has been paid, `getSubscription` reports the subscription as trialing. Needs `@dashcommerce/core` with card-check trials (same release).

- [#177](https://github.com/emdashCommerce/dashcommerce/pull/177) [`8b6e70f`](https://github.com/emdashCommerce/dashcommerce/commit/8b6e70f04e011aca366bef5382d87819e377a715) Thanks [@moset15](https://github.com/moset15)! - Paystack subscriptions. Checkout creates one Paystack plan per subscription and starts the first payment on it; Paystack charges each renewal, which core records as a paid invoice with no second order. Cancel, from the admin or the customer's subscription page, uses the subscription's code and email token from Paystack's events; Paystack can't re-enable a cancelled subscription, so there is no resume. Subscription and failed-invoice webhooks keep the subscription's state in step. Paystack's own intervals only, one subscription per order, and no coupons or vendor splits on a subscription: each is refused at checkout before Paystack is called. A subscription with a free trial starts with a small card check, refunded straight away. Needs `@dashcommerce/core` with provider subscription references (same release).

- [#189](https://github.com/emdashCommerce/dashcommerce/pull/189) [`efbfb17`](https://github.com/emdashCommerce/dashcommerce/commit/efbfb171d648fcc793ad6d232930cc4d8fb9f4b5) Thanks [@moset15](https://github.com/moset15)! - Refunds now tell "refused" apart from "unconfirmed". When nothing was refunded (over the balance, or a provider refusal such as Paystack's KES 5 minimum), the admin refund route answers 422 `REFUND_REFUSED` and the refund card unlocks with the reason. When the outcome isn't known (a timeout, a provider 5xx), it answers 409 `REFUND_UNCONFIRMED` and holds the order on the server: no other refund for it until "Check refund status" settles that one, even after a reload. If that refund can never be settled, an admin can discard the hold from the refund card (`POST admin/orders/refund-hold/discard`) after checking the provider's dashboard. When the provider's webhook records a refund before the admin's request comes back, a Restock the admin asked for is still applied, once. Core exports `RefundRefusedError` for provider packages. The Stripe adapter tags refunds with `metadata.refundRequestId` and finds an earlier one before creating another, since Stripe forgets idempotency keys after 24 hours. The conformance kit gains an optional `refundRefusal` check, and its provider-errors check now fails a provider that reports a 5xx as refused. Paystack now needs core 0.12.0 or later, because it throws core's `RefundRefusedError`.

## 0.2.1

### Patch Changes

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`4cfc44b`](https://github.com/emdashCommerce/dashcommerce/commit/4cfc44b43abf2524c07ddf3ccddb3ca8f0a825d7) Thanks [@cavewebs](https://github.com/cavewebs)! - A vendor now has a payout country, chosen before their payout account is created and checked with the payment provider.

  - Providers can implement `listPayoutCountries(ctx, credentials)` to say which countries the store's account can pay vendors in. Stripe reads its supported countries from Stripe, and Paystack reports the countries of the store's own Paystack account. A provider that does not implement it, or returns `null`, accepts any country as before.
  - Core refuses a Stripe Connect account, a provider payout account or a typed-in account id in a country the provider does not list, and records the country on the vendor as `payoutCountry`. The country cannot change while the vendor has a payout account.
  - Stripe Connect onboarding now needs a country for a new vendor. Sending a fresh link to a vendor who already has a Stripe account is unchanged.
  - Adding a vendor with an existing provider account id, or typing in a new one when editing a vendor, now needs `payoutCountry`. The Vendors page has a Payout country field for both.
  - Vendors onboarded before this keep working. A Stripe vendor's country is filled in from their account the next time it is refreshed, and an existing typed-in account can be saved again without a country.

## 0.2.0

### Minor Changes

- [#128](https://github.com/emdashCommerce/dashcommerce/pull/128) [`8975041`](https://github.com/emdashCommerce/dashcommerce/commit/89750414cdccfde88bc039e6b19078b95ff2bf4b) Thanks [@moset15](https://github.com/moset15)! - Cart coupons work with Paystack. A cart with a coupon used to get a 409 at checkout ("does not support: coupons"). Core already sends Paystack the total after the discount, so the package now declares `coupons`.

- [#152](https://github.com/emdashCommerce/dashcommerce/pull/152) [`cb24d6a`](https://github.com/emdashCommerce/dashcommerce/commit/cb24d6a3c51a23e4139df0887d42dee501a3f8bf) Thanks [@moset15](https://github.com/moset15)! - Multi-vendor payments with Paystack splits.

  - Each vendor gets a Paystack subaccount from the Vendors page: banks and mobile money in the shop's own Paystack country (M-PESA, Airtel and Telkom in Kenya), an account-holder lookup, then the subaccount. A mobile number typed as +254 7… is sent to Paystack as 07…. A vendor in another country gets a clear message instead of Paystack's error. Paystack creates subaccounts unverified; they work at once and show as unverified until Paystack verifies them. Paystack accepts a second subaccount for the same account, so setup first looks for an active one with the same account number and business name and reuses it: a retry after a timeout or a failed save creates no duplicate.
  - At checkout each vendor's share goes to their subaccount as a flat split; the shop keeps the rest and pays Paystack's fee. Shares that take the whole amount are refused, since the fee would have nothing to come from; with a core that recognises `split_not_possible`, the shopper gets a 409 explaining it rather than a 500. The same goes when the shop's share is smaller than Paystack's fee and Paystack refuses the split.
  - `charge.success` reports each party's amount and Paystack's fee, recorded on the order.
  - Refunds on a split payment go through Paystack as usual and come from the shop's balance; the order page warns that vendor shares aren't pulled back.
  - Needs `@dashcommerce/core` 0.6.0 or later: the peer range is now `>=0.6.0 <1.0.0`.

### Patch Changes

- [#94](https://github.com/emdashCommerce/dashcommerce/pull/94) [`fdb2c45`](https://github.com/emdashCommerce/dashcommerce/commit/fdb2c457c39f70cc165aa18e618125a8f184c0cd) Thanks [@moset15](https://github.com/moset15)! - When the payment provider refuses the cart's currency, checkout now tells the customer: "This shop can't take payments in USD right now. Choose another currency, or contact the shop." Before, `create-session` answered 500 and the customer saw "Payment couldn't start. Please try again in a moment", which retrying never fixed.

  Providers signal it by throwing `CurrencyNotSupportedError` (exported from `@dashcommerce/core/payment-provider`) from `initCheckout`. Paystack does this for a currency it doesn't support and for its `unsupported_currency` refusal (an account not enabled for that currency).

- [#153](https://github.com/emdashCommerce/dashcommerce/pull/153) [`15d6c94`](https://github.com/emdashCommerce/dashcommerce/commit/15d6c94f0d5367e122e239c662e7c8b1ba9377ca) Thanks [@moset15](https://github.com/moset15)! - Vendor payout accounts in countries where the provider's API can't look up account names.

  - `PaymentProvider` gains optional `payoutVerificationCountries` (ISO-2 codes): the countries where `resolvePayoutAccount` can confirm an account name. In any other country the Vendors page doesn't ask for a look-up, tells the admin to check the number with the vendor, and saves the account as unverified. Providers that don't set it behave as before.
  - Paystack sets it to Nigeria and Ghana, the only countries its `/bank/resolve` API covers, so a Kenyan or South African shop can set up a vendor's bank or M-PESA account from the form.

## 0.1.0

### Minor Changes

- [#85](https://github.com/emdashCommerce/dashcommerce/pull/85) [`222a14b`](https://github.com/emdashCommerce/dashcommerce/commit/222a14b59e831bad01f4b1b0ba38740bc9be46b8) Thanks [@moset15](https://github.com/moset15)! - New package: a Paystack payment provider for DashCommerce, built on core's PaymentProvider interface.

  - Card and M-Pesa payments through Paystack's hosted page, or its Popup over your checkout. Currencies: KES, NGN, GHS, ZAR and USD.
  - Orders are created only from a signed `charge.success`, confirmed against Paystack before the order is written. `Paystack-Signature` (with a `whsec_` secret, 300-second replay window) and `x-paystack-signature` (with the `sk_` key) are both verified.
  - Repeat and overlapping webhook deliveries run once: each `charge.success` and `refund.*` event carries an event id core can deduplicate on.
  - Refunds by transaction reference, guarded against duplicates on retry, with `refund.*` webhooks moving each refund to succeeded or failed.
  - "Test Paystack connection" in Settings checks the saved key in test or live mode.

  Needs `@dashcommerce/core` 0.4.0 or later. Register it with `import "@dashcommerce/paystack"` in a server module, add `api.paystack.co` to `allowedHosts`, and point Paystack's webhook at `…/checkout/webhook?provider=paystack`; see the package README.
