---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

Listing cards now show their sold-out badge when a tracked product's live stock runs out, not only when its `stock_status` field says so: "Sold out" on the starter's cards, and the core `ProductCard`'s existing "Out of stock". Live stock is kept by the plugin and nothing updates that field, so a product could sell out and still look available until the shopper opened it.

- **Cards.** `ProductCard` and the starter's home, shop, category and tag cards render their sold-out badge hidden for tracked products. After the page loads, a small script (`LiveSoldOut`, no React) asks `GET /stock` about them once, 50 ids a request, and reveals the badge for each tracked product with nothing left; a product with variants needs every active variant at 0, and one active variant that doesn't track stock keeps it in stock. `ProductCard` keeps the hidden badge's space, so revealing it doesn't shift the grid. Pages with no tracked products send no request.
- **Only adds.** A badge set through `stock_status` stays. Untracked products, products that allow backorders, and failed requests leave cards as the field says. The starter's sandboxed edition has no `/stock` route, so its cards don't opt in.
- **`GET /stock`** adds `untrackedVariants`, the number of active variants that don't track stock, when there are any. `variants` is unchanged, so add-to-cart and the admin Live stock panel read it as before.
- **Your own cards** can opt in with `stockCardId` and `<LiveSoldOut />` from `@dashcommerce/core/astro`.
