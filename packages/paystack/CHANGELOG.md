# @dashcommerce/paystack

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
