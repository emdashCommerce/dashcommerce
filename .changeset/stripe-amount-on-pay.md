---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

The Stripe card form now charges the total the shopper sees. It starts without a PaymentIntent and follows the cart, so a delivery option, location or coupon chosen at checkout changes the amount; the intent is made when Pay is pressed. `checkout/create-intent` takes an optional `expectedTotal` and answers 409 `cart_totals_changed` when the re-priced total differs, so the shopper is never charged an amount they didn't see. A shopper now holds stock once: pressing Pay again replaces their earlier hold, and their own hold no longer counts against them. The starter shows the coupon box on the Stripe form again.
