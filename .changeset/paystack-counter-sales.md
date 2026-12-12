---
"@dashcommerce/paystack": minor
---

Counter sales with Paystack: an M-PESA prompt on the customer's phone (KES), Pay on their phone through Paystack's own checkout page (any currency the account takes, with vendor splits), and card terminals through payment requests (NGN, GHS, ZAR, USD). `paymentrequest.success` creates the order for a terminal sale, and a terminal sale's refund is refused with a pointer to the Paystack dashboard. A declined charge now shows Paystack's own reason.
