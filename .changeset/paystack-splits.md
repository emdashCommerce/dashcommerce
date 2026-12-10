---
"@dashcommerce/paystack": minor
---

Multi-vendor payments with Paystack splits.

- Each vendor gets a Paystack subaccount from the Vendors page: banks and mobile money in the shop's own Paystack country (M-PESA, Airtel and Telkom in Kenya), an account-holder lookup, then the subaccount. A mobile number typed as +254 7… is sent to Paystack as 07…. A vendor in another country gets a clear message instead of Paystack's error. Paystack creates subaccounts unverified; they work at once and show as unverified until Paystack verifies them. Paystack accepts a second subaccount for the same account, so setup first looks for an active one with the same account number and business name and reuses it: a retry after a timeout or a failed save creates no duplicate.
- At checkout each vendor's share goes to their subaccount as a flat split; the shop keeps the rest and pays Paystack's fee. Shares that take the whole amount are refused, since the fee would have nothing to come from; with a core that recognises `split_not_possible`, the shopper gets a 409 explaining it rather than a 500. The same goes when the shop's share is smaller than Paystack's fee and Paystack refuses the split.
- `charge.success` reports each party's amount and Paystack's fee, recorded on the order.
- Refunds on a split payment go through Paystack as usual and come from the shop's balance; the order page warns that vendor shares aren't pulled back.
- Needs `@dashcommerce/core` 0.6.0 or later: the peer range is now `>=0.6.0 <1.0.0`.
