---
"@dashcommerce/core": minor
---

Live stock now lives in a `stock_levels` plugin collection, with a public `GET /stock` lookup and an admin `POST /admin/stock/set` action to restock to any quantity.

Paid orders no longer write `stock_quantity` on the product. Plugin `content.update` on EmDash 1.6 stages a draft and leaves the published row unchanged, so those writes never moved what checkout reads.

The product's published `stock_quantity` (and a variant's `stockQuantity`) is the merchant-set baseline. Publishing a different number resets live on-hand. Publishing the same number is a no-op in EmDash, so restocking back to the baseline (sold 3 of 10, restock to 10) uses `POST /admin/stock/set`.

Existing shops on EmDash 1.6+: sales that ran on 0.5.0 only staged drafts. Live published stock is still the original number. Recount from orders, then either publish a new quantity or call the admin set-stock action. Discard any leftover stock-only drafts so publishing them does not reset the count.

A full refund with Restock puts the order's units back. A partial refund without line quantities leaves stock alone. A paid order after a sell-out stays on hold (including when payment already mismatched) until stock is replenished.
