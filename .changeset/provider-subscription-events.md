---
"@dashcommerce/core": minor
---

Provider-managed subscriptions can be matched by the provider's own subscription id. A `subscription.updated` event may carry `providerSubscriptionRef` (the provider's id, when it differs from the one core stores) and `providerSubscriptionToken`; core keeps both on the subscription, matches later events that name only the ref, and passes them back to `cancelSubscription` and `resumeSubscription`. An event that arrives before the first payment creates the subscription is kept for a week and applied when it does. Providers can say they cancel at period end (`capabilities.subscriptionCancel: "period_end"`), and the admin then offers only that. A refused subscription action (`SubscriptionActionRefusedError`) answers 409 with the reason instead of 500, and a cart the provider refuses (`CheckoutRefusedError`) answers `create-session` with a 409 and the provider's message. The token never leaves the server.
