---
"@dashcommerce/core": patch
---

Admins can undo "Cancel at period end" with a new "Keep subscription" button, before the period ends. Stripe always can; another provider can if it implements the new optional `keepSubscription` method (Paystack and Flutterwave can't yet). Cancelling at period end again after keeping now reaches Stripe instead of replaying the first request.
