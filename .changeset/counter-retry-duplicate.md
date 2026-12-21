---
"@dashcommerce/core": patch
---

A late payment for a counter sale attempt that the seller retried, arriving after the retry was paid, now creates an on-hold duplicate order naming the retry's order instead of a second normal one. A counter sale's draft cart now carries `checkoutStartedAt` and a session named by its retry chain (`counter-sale:<first attempt's draft id>`); the counter sale record keeps `retryChain` so a retry of a retry joins the same chain. A separate sale by the same seller is never flagged. The stock hold keeps the seller's session, so a new sale still isn't refused for stock the seller's unpaid attempt holds. Counter sales started before this change are not linked.
