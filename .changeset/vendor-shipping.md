---
"@dashcommerce/core": minor
---

Each vendor now ships their own products and charges their own shipping fee.

- A vendor has shipping rules: a list of countries and one fee per order for each currency they sell in. A country in no rule is not shipped to. There is no "everywhere" rule.
- A cart with physical items from a vendor adds that vendor's fee once the shopper's country is known, whatever the quantity. A cart with items from three vendors has three fees. Digital items carry no fee.
- Your own shipping zones and methods now cover only your own products. The shopper still picks one of your methods when the cart has your products in it; a cart of vendors' items alone needs none. Your weight-based and free-over-an-amount rates are worked out from your own items only.
- The cart and checkout summaries show one shipping row per vendor, with the vendor's name.
- If a vendor does not ship to the shopper's country, or has no fee in the cart's currency, checkout is refused with code `vendor_does_not_ship` and the affected `lineIds`, before anything is reserved or charged. The cart lists the same lines as `unshippableLineIds` as soon as a country is set, and `HostedCheckoutForm` names them.
- `cart/delivery` only offers countries that every vendor in the cart ships to.
- The fees are worked out again from the vendor's rules at checkout, so a fee changed while an item sat in a cart is the one charged.
- Orders record each vendor's shipping fee as `vendorShipping`.

**Action needed on a marketplace store.** A vendor's physical product cannot be added to a cart until the vendor has at least one shipping rule (`cart/items` answers 409 `seller_unavailable`), and one already in a cart is refused at checkout. Add rules for every vendor who sells physical products when you upgrade. There is no screen for this yet: an admin sets them with `PATCH admin/vendors/item`, for example `{ "shippingRules": [{ "countries": ["KE", "UG"], "fee": { "KES": 30000 } }] }`. The list replaces the vendor's rules; `[]` clears them. Country codes are two upper-case letters, a country can be in only one rule, and each fee is a whole number of minor units in one of the store's enabled currencies.

A coupon that gives free shipping still frees only your own shipping method, not a vendor's fee. How a payment is divided between you and the vendors has not changed in this release. On Stripe Connect a vendor already receives everything except your fee, so their shipping fee reaches them. With a provider that splits the payment (Paystack, Flutterwave) a vendor's share is still worked out from their item prices alone, so their shipping fee is charged to the shopper and stays with you for now.

A store on Stripe with Connect off is unchanged: it has no marketplace, and your own shipping covers every product.

`cart/shipping-methods` now also returns `required`, which is `false` when the cart needs none of your methods.
