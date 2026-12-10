---
"@dashcommerce/core": minor
---

A provider can refuse a vendor split with a `SplitNotPossibleError` (or any error with `code: "split_not_possible"`), for example when the vendors' shares leave the shop nothing to pay the provider's fee from. `checkout/create-session` then answers 409 with a message the shopper can act on and logs the reason, instead of a 500.
