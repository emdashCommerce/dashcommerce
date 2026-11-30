---
"@dashcommerce/core": patch
---

Require POST to create checkout sessions and verify that payment events match the checkout draft's provider and reference before settling the order or releasing its stock lock.

Provider adapters should return the checkout reference on their normalized webhook events. They can also return it in `getPaymentStatus` so Core can compare the reference reported by the provider's verification API with the draft.
