---
"@dashcommerce/core": minor
"@dashcommerce/starter": patch
---

Add product variant admin CRUD, a public variants list, and a storefront picker so variable products (sizes, colours) can be bought.

Merchants manage variants under **Variants**. The product page shows option selects, updates price/stock/image for the chosen combination, and sends `variantId` to the cart. Out-of-stock options are disabled. Existing simple products are unchanged.
