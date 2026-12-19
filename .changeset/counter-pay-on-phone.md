---
"@dashcommerce/core": minor
---

Counter sales can take payment by "Pay on their phone": the provider's own payment page, shown as a QR code drawn by the page itself, or shared by WhatsApp, SMS, copy or email. Providers opt in with the `link` method and return `paymentUrl`. Vendors' products can now be sold at the counter by the methods a provider lists in `inPersonSplitMethods`, with each vendor's share worked out as for online checkout.
