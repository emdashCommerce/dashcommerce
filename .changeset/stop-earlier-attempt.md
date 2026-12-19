---
"@dashcommerce/core": patch
---

Pressing Pay again now stops the shopper's earlier checkout attempt at the provider first, where the provider allows it, so both can't be paid. Core cancels the Stripe card form's PaymentIntent, and calls a provider's new optional `cancelCheckout` for any other checkout; the Stripe adapter expires the Checkout Session. If the earlier attempt is paid or its payment is still going through, `checkout/create-intent` and `checkout/create-session` answer 409 `earlier_payment_processing`, make no new payment, draft, stock hold or free order, and both checkout forms show the new storefront text `checkout.earlierPaymentProcessing`. A provider error lets the new attempt go ahead, with a warning in the log. Core keeps one `attempt:<sessionId>` record per cart session, deleted when that attempt's order is created. The conformance kit checks `cancelCheckout` when a provider has it.
