---
"@dashcommerce/core": patch
---

The coupon settings "limit per customer" and "exclude sale items" now work; both were saved and never read.

- **Limit per customer** goes by the email address, counted from the orders that used the coupon. A shopper often enters the code before the email, so checkout looks again once it has the address: a coupon that address has used up is taken off, and the shopper gets `409 cart_totals_changed` with the new total to confirm, before anything is charged. When the cart already has the address, `cart/coupon` refuses the code.
- **Exclude sale items** leaves out lines sold below their compare-at price, for every discount type. The code is refused when nothing in the cart is at full price. The minimum and maximum order still go by the whole cart. Cart lines carry a new optional `onSale`, set with the price.
