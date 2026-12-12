---
"@dashcommerce/paystack": minor
---

Paystack subscriptions. Checkout creates one Paystack plan per subscription and starts the first payment on it; Paystack charges each renewal, which core records as a paid invoice with no second order. Cancel and resume from the admin use the subscription's code and email token from Paystack's events. Subscription and failed-invoice webhooks keep the subscription's state in step. Paystack's own intervals only, one subscription per order, and no free trials, coupons or vendor splits on a subscription: each is refused at checkout before Paystack is called. Needs `@dashcommerce/core` with provider subscription references (same release).
