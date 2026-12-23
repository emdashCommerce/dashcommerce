# @dashcommerce/flutterwave

## 0.1.1

### Patch Changes

- [#255](https://github.com/emdashCommerce/dashcommerce/pull/255) [`439d4fb`](https://github.com/emdashCommerce/dashcommerce/commit/439d4fbce660fddb2741bdc528b5c4785d697424) Thanks [@moset15](https://github.com/moset15)! - Adds `cancelCheckout`: when the shopper presses Pay again, the earlier hosted link is disabled (`POST /v3/payments/link/disable`) and its `tx_ref` is checked, so a payment already made, or still pending on it for under 15 minutes, refuses the new attempt instead of being paid twice. A pending transaction older than that is treated as abandoned. Needs `@dashcommerce/core` with `cancelCheckout`; older core ignores it. Unit-tested with fixtures from Flutterwave's docs only.

## 0.1.0

### Minor Changes

- [#107](https://github.com/emdashCommerce/dashcommerce/pull/107) [`f8a15c8`](https://github.com/emdashCommerce/dashcommerce/commit/f8a15c8fcd7359f51cf93fc033f5f580c2ad1bc0) Thanks [@alexasomba](https://github.com/alexasomba)! - New package: a Flutterwave payment provider for DashCommerce, built on core's PaymentProvider interface.

  - Hosted checkout and on-page Flutterwave Inline (card, M-Pesa, mobile money) in NGN, USD, GBP, EUR, KES, GHS, ZAR, UGX, TZS, RWF, XOF, XAF, ZMW, MWK and EGP.
  - Amounts convert at the boundary using the currency's minor-unit factor, now available in Core's payment-provider entry point. UGX, RWF, XOF and XAF use whole units in both systems.
  - Orders only from a signed `charge.completed`, confirmed with a live verify. `verif-hash` is checked in constant time against the secret hash; repeat and overlapping deliveries are deduplicated.
  - Refunds by transaction id or `tx_ref`, with a durable reservation before submission. A retry can recover the original result without sending another refund. Acceptance stays pending until Flutterwave confirms disbursement or failure.
  - Split payments: core's exact per-vendor allocations map to `subaccounts` with `flat_subaccount`, for hosted and Inline. The subaccount default may be percentage or flat; the transaction override keeps the shares exact.
  - In-admin vendor onboarding: list banks or mobile-money channels, verify the account name, create the collection subaccount, and store the masked result. Re-adding the same bank account returns the existing subaccount instead of failing.
  - Cart discounts: `capabilities.coupons` is true; the discount is applied to the amount Flutterwave charges.
  - Subscriptions through Flutterwave Payment Plans: one plan per checkout (the plan id is the subscription key), `payment_plan` on hosted and Inline, verified renewal invoices matched to the plan, amount and currency, and cancel/resume through the plan. Late renewals do not reactivate cancelled subscriptions. Card-only; no trials, pause or in-place upgrades.
  - Split reconciliation: parses `meta.split_settlement_info` and `app_fee` into core's `splitSettlement`, so the order records what each subaccount earned.
  - "Test Flutterwave connection" checks the saved key in test or live mode with a read-only balances call.

  Install alongside the Core 0.6 release that includes the payout onboarding, split settlement, subscription and currency conversion changes used by this provider. Register with `import "@dashcommerce/flutterwave"`, add `api.flutterwave.com` to `allowedHosts`, and point the webhook at `…/checkout/webhook?provider=flutterwave`.
