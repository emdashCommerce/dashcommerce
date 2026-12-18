---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

Prices in zero-decimal currencies (UGX, RWF, XAF, XOF, JPY…) and three-decimal ones (KWD, BHD…) now show their real value on the storefront, in the starter's shop pages and product structured data, and in the admin. They used to be divided by 100, so UGX 5,000 showed as UGX 50. The coupon form now saves a fixed amount in the currency's own unit; existing fixed coupons in those currencies now show the amount they were stored with, so check it is the amount you meant.
