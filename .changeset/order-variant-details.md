---
"@dashcommerce/core": patch
---

Orders now say which variant was bought. A line's options (size, colour) and SKU were never saved on the order, so the vendor's new-order email, the receipt and the admin order page all showed only the product's name, and `/extension/orders/item` returned an empty `sku` and no `attributes`. Checkout now records both from the variant as it is at that moment, for online and counter sales. The vendor's email, the receipt, the thank-you page and the shopper's account show the options after the name, "Logo tee (Size: M, Colour: Black)", and the admin order page lists them above the SKU. A product without variants keeps its own SKU on the order. The shopper's order routes return `attributes` on each item that has them, but not the SKU; the authenticated `/extension/orders/item` route returns both. Orders placed before this change stay as they were.
