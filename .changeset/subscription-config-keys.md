---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

Read a product's subscription settings whether they're written in snake_case (`interval_count`, `trial_days`, `stripe_price_id`) or camelCase. Checkout reads camelCase, so snake_case settings were dropped: a product set to bill every 3 months was billed monthly on Stripe (the count fell back to Stripe's default of 1), and a snake_case trial was ignored. The demo catalogue and starter seed, which used `interval_count`, now use camelCase.
