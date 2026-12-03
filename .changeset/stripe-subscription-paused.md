---
"@dashcommerce/core": patch
---

Store a Stripe subscription as `paused` when its collection is paused. Pausing sets `pause_collection`, but Stripe keeps the status `active`, so the row stayed Active and the admin's Resume button never appeared. An active or trialing subscription with `pause_collection` set is now stored as `paused`, and goes back to its Stripe status once collection resumes. Other statuses (such as `past_due`) are kept as Stripe sends them.
