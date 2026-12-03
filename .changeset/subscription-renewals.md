---
"@dashcommerce/core": minor
---

Charge Stripe subscription renewals the right amount, and show it.

- Every period now charges the items at full price, their tax and the chosen shipping. With flat or table tax, the tax line recurs with the subscription; before, it was a one-time line, so renewals were charged without tax.
- A coupon on a subscription discounts the first payment only. A one-time Stripe coupon takes the first invoice down to the cart total; before, subscription checkouts ignored the coupon, so the first charge didn't match the cart.
- Providers get the renewal amount as `InitCheckoutInput.renewalAmount`, so a provider that bills from a plan can create the plan for it.
- Each subscription records `renewalAmount`: for Stripe, the sum of its recurring items; for provider-managed subscriptions, the provider's plan amount, or the first payment when the provider doesn't report one. The admin subscription list, past-due widget, customer page and customer portal show it instead of the product price alone; older rows fall back to price × quantity until their next update.
