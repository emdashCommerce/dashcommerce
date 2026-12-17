---
"@dashcommerce/core": minor
---

A second webhook secret for Stripe Connect. Stripe sends a vendor's `account.updated` (they finished onboarding and can sell) and `payout.*` (their payout emails) only through a "Connected accounts" destination, which signs with its own `whsec_`. Until now those events failed the signature check, so a vendor became ready only when an Admin pressed Refresh on the Vendors page.

- New setting `stripeConnectWebhookSecret`, under Settings → Multi-vendor while "Enable multi-vendor marketplace" is ticked. Like the other secrets it is write-only, masked when read back, and only an Admin can change it.
- `checkout/webhook` tries the main Stripe webhook secret first, then the Connect secret, and accepts the event if either verifies. An event only the Connect secret verifies is acted on only if it is `account.updated` about the connected account it came from or a `payout.*` from a connected account; anything else is answered 200 and ignored, since vendors can cause events on their own accounts. A signature neither secret verifies still gets a 400, and a redelivered event is still recorded once.
- The Vendors page says whether vendor status updates automatically or needs Refresh after onboarding.

To set it up, add a destination in Stripe with **Events from: Connected accounts**, the events `account.updated`, `payout.paid`, `payout.failed`, `payout.canceled` and `payout.updated`, and the same webhook URL, then paste its signing secret into the new field.
