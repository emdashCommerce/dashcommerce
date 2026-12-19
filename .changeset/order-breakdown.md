---
"@dashcommerce/core": patch
---

The thank-you page and the admin order page now show the order's breakdown above the total, the same rows as the receipt email: subtotal, the discount and shipping when above zero, and the tax rows (marked as included for tax-inclusive prices). Before, the thank-you page showed only the items and the total, and the admin page only the total, paid and refunded. The public `orders/by-draft` response adds `subtotal`, `discountTotal`, `shippingTotal`, `taxTotal`, `taxLines` and `inclusiveTax`; the email stays masked and no address is added.
