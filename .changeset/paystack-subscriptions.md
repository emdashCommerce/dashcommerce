---
"@dashcommerce/paystack": minor
---

Paystack subscriptions. Checkout creates one Paystack plan per subscription and starts the first payment on it; Paystack charges each renewal, which core records as a paid invoice with no second order. Cancel, from the admin or the customer's subscription page, uses the subscription's code and email token from Paystack's events; Paystack can't re-enable a cancelled subscription, so there is no resume. Subscription and failed-invoice webhooks keep the subscription's state in step. Paystack's own intervals only, one subscription per order, and no coupons or vendor splits on a subscription: each is refused at checkout before Paystack is called. A subscription with a free trial starts with a small card check, refunded straight away. Needs `@dashcommerce/core` with provider subscription references (same release).
