---
"@dashcommerce/core": minor
---

Record a hosted order when the shopper returns. For providers other than Stripe, the thank-you page's order poll now checks the payment with the provider (at most every 10 seconds) and records a verified payment the same way the webhook does, so a late or missing webhook no longer leaves the shopper on "Confirming your order…" and the merchant with a payment but no order. Order creation now claims the payment first, so the webhook and the return check never create two orders. A webhook that arrives after the return check still records the provider's split settlement on the order.
