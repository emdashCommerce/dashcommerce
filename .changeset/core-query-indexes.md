---
"@dashcommerce/core": patch
---

Index the fields core queries by. EmDash refuses a query on a field the collection doesn't index, and two lookups used unindexed fields:

- `refunds.refundRequestId`: every admin refund looks up its request id first, so refunds failed with "Cannot query on non-indexed field 'refundRequestId'".
- `customers.stripeCustomerId`: `customer.subscription.*` webhooks find the customer by their Stripe customer id, so every paid Stripe subscription answered 500 "Cannot query on non-indexed field 'stripeCustomerId'" and was never recorded.

The route test harness now refuses `where`, `orderBy` and `count` on fields a collection doesn't index, as EmDash does.
