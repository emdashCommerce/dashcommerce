---
"@dashcommerce/flutterwave": patch
---

Adds `cancelCheckout`: when the shopper presses Pay again, the earlier hosted link is disabled (`POST /v3/payments/link/disable`) and its `tx_ref` is checked, so a payment already made, or still pending on it for under 15 minutes, refuses the new attempt instead of being paid twice. A pending transaction older than that is treated as abandoned. Needs `@dashcommerce/core` with `cancelCheckout`; older core ignores it. Unit-tested with fixtures from Flutterwave's docs only.
