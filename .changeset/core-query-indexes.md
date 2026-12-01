---
"@dashcommerce/core": patch
---

Index customers by their Stripe customer id. EmDash refuses a query on a field the collection doesn't index, and `customer.subscription.*` webhooks find the customer by `stripeCustomerId`, so every paid Stripe subscription answered 500 "Cannot query on non-indexed field 'stripeCustomerId'" and was never recorded.

The route test harness now refuses `where`, `orderBy` and `count` on fields a collection doesn't index, as EmDash does.
