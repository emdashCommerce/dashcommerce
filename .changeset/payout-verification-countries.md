---
"@dashcommerce/core": minor
"@dashcommerce/paystack": patch
---

Vendor payout accounts in countries where the provider's API can't look up account names.

- `PaymentProvider` gains optional `payoutVerificationCountries` (ISO-2 codes): the countries where `resolvePayoutAccount` can confirm an account name. In any other country the Vendors page doesn't ask for a look-up, tells the admin to check the number with the vendor, and saves the account as unverified. Providers that don't set it behave as before.
- Paystack sets it to Nigeria and Ghana, the only countries its `/bank/resolve` API covers, so a Kenyan or South African shop can set up a vendor's bank or M-PESA account from the form.
