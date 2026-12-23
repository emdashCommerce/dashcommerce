---
"@dashcommerce/core": patch
---

Pausing or resuming a Stripe subscription from the admin now saves Stripe's reply to the subscription at once, so the row shows Paused and its Resume button (or Active again) without waiting for the `customer.subscription.updated` webhook. Each pause and resume is its own request to Stripe, so pausing again soon after a resume really pauses; before, Stripe replayed its first answer to the repeated request key. The webhook still updates the row as before. Keep is unchanged: it waits for the webhook, so a repeated Keep reuses its request key.
