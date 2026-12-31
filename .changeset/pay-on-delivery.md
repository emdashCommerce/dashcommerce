---
"@dashcommerce/core": minor
---

Orders can be paid on delivery. Switch on "Allow pay on delivery" for a shipping method, and hosted checkout offers "Pay on delivery" beside paying online when the shopper picks that method.

- The order is placed at once with `providerId: "pay_on_delivery"`, `paymentStatus: "pending"` and nothing paid; stock is taken and the emails go out, the receipt saying what is still to pay. The route needs no payment provider set up for it.
- Marking the order completed records the payment and sends the `order.paid` event. Cancelling it puts the stock back. A refund only records money the shop handed back itself.
- Not offered for carts with downloads, vendors' items or subscriptions, or with Stripe Tax, whose tax isn't in the total until Stripe charges it. The limits on free orders per network, email address and day apply.
- `checkout/create-session` takes `payOnDelivery: true`, and answers `409 pay_on_delivery_unavailable` when the chosen method doesn't allow it. `cart/shipping-methods` marks the options that do.
