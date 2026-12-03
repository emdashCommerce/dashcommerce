# @dashcommerce/paystack

## 0.2.0

### Minor Changes

- [#128](https://github.com/emdashCommerce/dashcommerce/pull/128) [`8975041`](https://github.com/emdashCommerce/dashcommerce/commit/89750414cdccfde88bc039e6b19078b95ff2bf4b) Thanks [@moset15](https://github.com/moset15)! - Cart coupons work with Paystack. A cart with a coupon used to get a 409 at checkout ("does not support: coupons"). Core already sends Paystack the total after the discount, so the package now declares `coupons`.

## 0.1.0

### Minor Changes

- [#85](https://github.com/emdashCommerce/dashcommerce/pull/85) [`222a14b`](https://github.com/emdashCommerce/dashcommerce/commit/222a14b59e831bad01f4b1b0ba38740bc9be46b8) Thanks [@moset15](https://github.com/moset15)! - New package: a Paystack payment provider for DashCommerce, built on core's PaymentProvider interface.

  - Card and M-Pesa payments through Paystack's hosted page, or its Popup over your checkout. Currencies: KES, NGN, GHS, ZAR and USD.
  - Orders are created only from a signed `charge.success`, confirmed against Paystack before the order is written. `Paystack-Signature` (with a `whsec_` secret, 300-second replay window) and `x-paystack-signature` (with the `sk_` key) are both verified.
  - Repeat and overlapping webhook deliveries run once: each `charge.success` and `refund.*` event carries an event id core can deduplicate on.
  - Refunds by transaction reference, guarded against duplicates on retry, with `refund.*` webhooks moving each refund to succeeded or failed.
  - "Test Paystack connection" in Settings checks the saved key in test or live mode.

  Needs `@dashcommerce/core` 0.4.0 or later. Register it with `import "@dashcommerce/paystack"` in a server module, add `api.paystack.co` to `allowedHosts`, and point Paystack's webhook at `…/checkout/webhook?provider=paystack`; see the package README.
