---
"@dashcommerce/core": patch
---

Let a Stripe hosted checkout start for a subscription cart with a shipping method. Stripe refuses `shipping_options` outside payment mode, so a physical subscription with any shipping method chosen (even free local pickup) failed with "Payment couldn't start". In subscription mode the Stripe provider now leaves free shipping out and charges paid shipping as a "Shipping · <method>" line item that recurs with the subscription, so every period's delivery is charged. Shipping address collection is unchanged. Under Stripe Tax that line uses the account's default product tax code rather than Stripe's shipping tax code. Payment-mode checkouts and other providers are unchanged.
