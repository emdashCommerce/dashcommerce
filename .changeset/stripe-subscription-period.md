---
"@dashcommerce/core": patch
---

Store a Stripe subscription's billing period from its subscription item, where Stripe API versions from 2025-03-31 send it, with the subscription's own `current_period_start` / `current_period_end` as the fallback for older versions. Before, both were missing on current versions and fell back to "now", so the admin showed the period ending the day it started and the cancel dialog gave the wrong end date. With several items, the period that ends first is used; an event with no period keeps the stored one.
