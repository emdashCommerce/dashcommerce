---
"@dashcommerce/core": minor
---

Local pickup methods can carry a pickup location, opening hours and directions, set on the admin Shipping page. Checkout shows them when the shopper picks pickup and stops asking for a delivery address: name, email and phone are still collected when the payment provider needs them, and Stripe's page is no longer asked to collect a shipping address. The embedded Stripe card form takes a pickup cart's payment with one address, as hosted checkout does. The order, thank-you page, receipt email and admin order page say "Pickup" with the location.

The text is stored as plain text with length limits (300 / 1000 / 300 characters): control characters are dropped, and angle brackets are kept as typed, since every place that shows the text escapes it. Existing pickup methods keep working unchanged. For providers whose page doesn't collect details, a delivery order now needs a street and town before payment, not just the country.
