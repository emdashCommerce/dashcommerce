---
"@dashcommerce/core": minor
---

Add counter sales: staff sell in person from the shop's products and stock, with the payment taken by a prompt on the customer's phone or a card terminal through the payment provider. Off until an admin turns it on in Settings. Providers opt in with `inPersonMethods`, `listTerminals` and `startInPersonPayment`. The order is created through the same path as an online one, from the webhook or the hosted-return verification, and carries `channel: "in_person"` and the seller. Orders can be filtered by channel.
