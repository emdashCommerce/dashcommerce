---
"@dashcommerce/core": patch
---

Record Stripe subscription invoices on current Stripe API versions. From API version 2025-03-31 an invoice names its subscription under `parent.subscription_details` instead of `subscription`, so `invoice.paid` and `invoice.payment_failed` were ignored: no invoice rows, no renewal email, and a failed renewal didn't mark the subscription past due. Both shapes are read now, and the period comes from the invoice's subscription lines (the invoice's own period is a single moment on the first invoice).
