---
"@dashcommerce/core": minor
---

A vendor's products can only be bought while the vendor is ready to sell, and the operator can suspend a vendor.

- A vendor is ready when they are not suspended and have an active payout account with the store's active payment provider: on Stripe Connect a connected account that can take charges, on a split provider an active payout account with that provider.
- `cart/items` answers 409 with code `seller_unavailable` for a product whose vendor is not ready. The message does not name the vendor or say why.
- Checkout asks again for every line, so a vendor suspended after an item went into the cart cannot be paid. The line is reported as `seller unavailable` in the cart validation errors.
- `PATCH admin/vendors/item` takes `suspended: true | false` (Admin only), and the Edit vendor form has a Selling field for it.
- `GET admin/vendors` returns `sellBlock` on each vendor: `null`, `suspended`, `no_payout_account` or `missing`.

A store on Stripe with Connect off is unchanged: it has no marketplace, and the platform sells vendor products itself. A suspended vendor's products are refused there too.
