---
"@dashcommerce/core": minor
---

Free checkout. A cart that costs nothing (free downloads, or a coupon that covers everything) now checks out through hosted checkout without a payment provider: the order is created as paid, its downloads are granted, the receipt is emailed, and the shopper goes straight to the thank-you page. The hosted checkout form shows **Get it free** instead of the pay button for such a cart. A free order still needs the shopper's email and address (a shipping address when an item ships), cannot contain a subscription, and free orders are limited to 10 an hour per network, 3 an hour per email address and 1,000 a day per store. Submitting the same cart twice at once places one order. Embedded Stripe checkout (Elements) still refuses a free cart; use hosted checkout for free items. New storefront text keys: `checkout.getFree`, `checkout.freeHint` and `checkout.placingFreeOrder`.
