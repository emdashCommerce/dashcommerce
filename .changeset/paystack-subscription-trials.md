---
"@dashcommerce/paystack": minor
---

Free trials on Paystack subscriptions. A subscription with a trial is no longer refused: checkout takes a card-only check (KES 10, NGN 100, GHS 1, ZAR 5 or USD 2) with no plan, then the card is subscribed to the plan with `start_date` at the trial's end, and core refunds the check. Paystack keeps its fee on the refund. A card Paystack can't charge again can't start a trial. While nothing has been paid, `getSubscription` reports the subscription as trialing. Needs `@dashcommerce/core` with card-check trials (same release).
