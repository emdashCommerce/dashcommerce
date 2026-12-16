---
"@dashcommerce/core": patch
---

Tighten checkout and billing-portal handling.

- Hosted checkout renders shipping method titles, delivery estimates and prices as plain text.
- `checkout/create-intent` (Stripe Elements) now requires a delivery option for a cart with physical goods, as `create-session` already does. It answers 409 `shipping_selection_required` until one is chosen, and the form retries once it is. A store that ships physical goods through embedded checkout needs at least one shipping method for each zone it sells to.
- `checkout/create-intent` answers 409 `stripe_tax_requires_hosted_checkout` when the tax mode is Stripe Tax, because a PaymentIntent has no automatic tax. Use hosted checkout with Stripe Tax, or the flat or table tax mode with embedded checkout.
- The billing-portal routes keep a `returnUrl` only when it is on the store's own site, and use `/account` otherwise.
