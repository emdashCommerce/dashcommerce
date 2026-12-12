---
"@dashcommerce/core": minor
"@dashcommerce/paystack": patch
---

Refunds now tell "refused" apart from "unconfirmed". When nothing was refunded (over the balance, or a provider refusal such as Paystack's KES 5 minimum), the admin refund route answers 422 `REFUND_REFUSED` and the refund card unlocks with the reason. When the outcome isn't known (a timeout, a provider 5xx), it answers 409 `REFUND_UNCONFIRMED` and holds the order on the server: no other refund for it until "Check refund status" settles that one, even after a reload. Core exports `RefundRefusedError` for provider packages. The Stripe adapter tags refunds with `metadata.refundRequestId` and finds an earlier one before creating another, since Stripe forgets idempotency keys after 24 hours. The conformance kit gains an optional `refundRefusal` check, and its provider-errors check now fails a provider that reports a 5xx as refused.
