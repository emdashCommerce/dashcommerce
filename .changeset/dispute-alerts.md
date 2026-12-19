---
"@dashcommerce/core": minor
"@dashcommerce/paystack": minor
---

Disputes (chargebacks) from any payment provider.

- New normalised event `dispute.updated` (`providerDisputeId`, `paymentReference`, `status` of `open`, `won` or `lost`, `amount`, `currency`, optional `reason` and `dueAt`). The Stripe adapter maps `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed`; the Paystack adapter maps `charge.dispute.create`, `charge.dispute.remind` and `charge.dispute.resolve`.
- Core finds the order by payment reference (only when the same provider took the payment) and records the dispute on the order's new optional `disputes` field. Existing orders are unaffected.
- The first time core sees a dispute, it emails the store's admin users once, with the amount, the deadline (in the shop's time zone when its country has only one, otherwise UTC, with the time left) and where to answer it (the provider's dashboard), and warns not to ship while it's open. If the email fails, the dispute is kept marked `alertPending` and the webhook answers 500, so the provider's retry (or any later event for the dispute) sends it.
- A lost dispute counts like a refund: a succeeded refund with the reason "Dispute lost", capped at what is still refundable, and the order's totals and statuses are worked out again. The customer gets no refund email; extensions get the usual `order.refunded` event, with the `providerDisputeId`. The order's totals are written first, with the amount counted for the dispute, then the refund row, so a retry after a failure in between adds the row without counting the loss twice. A won dispute leaves the totals alone; a lost dispute that later turns won stops counting.
- A dispute on a subscription renewal is recorded on the renewal's invoice and alerted, without counting against any order. For Stripe, core asks which invoice the disputed PaymentIntent paid (`/v1/invoice_payments`, or the PaymentIntent's `invoice` on API versions before 2025-03-31); a dispute on a subscription's first payment is recorded on its checkout order, which is stored under the subscription id, including one that arrives before the order is created.
- A dispute that arrives before its order (Stripe can send `charge.dispute.created` before `checkout.session.completed`) is kept for up to seven days and applied once the order is created.
- A lost dispute on a payment split with vendors is flagged on the admin order page; vendor shares are not clawed back automatically.
- The admin order page shows a Disputes card, with "Don't ship until this is resolved" while one is open, and asks for confirmation before marking such an order completed.
- The payment provider conformance kit accepts `dispute.updated` and checks its shape; Paystack's conformance tests now also run against a dispute webhook.
- Paystack documents the dispute events but not their payload, so the adapter reads them defensively: an event missing the dispute id, the transaction reference, the amount or a known resolution is left unhandled. Paystack sends no event id, so the event name, dispute id and outcome stand in for one.
