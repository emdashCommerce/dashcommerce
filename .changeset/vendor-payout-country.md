---
"@dashcommerce/core": minor
"@dashcommerce/paystack": patch
---

A vendor now has a payout country, chosen before their payout account is created and checked with the payment provider.

- Providers can implement `listPayoutCountries(ctx, credentials)` to say which countries the store's account can pay vendors in. Stripe reads its supported countries from Stripe, and Paystack reports the countries of the store's own Paystack account. A provider that does not implement it, or returns `null`, accepts any country as before.
- Core refuses a Stripe Connect account, a provider payout account or a typed-in account id in a country the provider does not list, and records the country on the vendor as `payoutCountry`. The country cannot change while the vendor has a payout account.
- Stripe Connect onboarding now needs a country for a new vendor. Sending a fresh link to a vendor who already has a Stripe account is unchanged.
- Adding a vendor with an existing provider account id, or typing in a new one when editing a vendor, now needs `payoutCountry`. The Vendors page has a Payout country field for both.
- Vendors onboarded before this keep working. A Stripe vendor's country is filled in from their account the next time it is refreshed, and an existing typed-in account can be saved again without a country.
