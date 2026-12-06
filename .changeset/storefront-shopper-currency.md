---
"@dashcommerce/core": minor
"@dashcommerce/starter": patch
---

Storefront prices follow the shopper's currency. Before, a shopper who switched to KES saw KES in the cart but USD on the home, shop, category, tag and product pages, and a first visit showed each product's first listed price (often USD) while the currency picker said KES.

- Cart responses set a `dashcommerce_currency` cookie with the cart's currency.
- New `shopperCurrency(Astro.cookies)` in `@dashcommerce/core/astro` returns the cart's currency, or the shop's default currency (the one a new cart starts in) before there is a cart. `storefrontCurrency(Astro.cookies)` reads the cookie alone; a malformed cookie counts as unset.
- The starter's pages pass it to core's product components and their own price labels. `<ProductGrid>`, `<ProductDetails>` and the product grid and embed blocks use it when no `currency` prop is passed; `<ProductCard>` follows the cart cookie. A product with no price in that currency shows "Not available in KES" (core's existing message) or no price on cards.
- The product page's JSON-LD offer uses the same currency and amount the page shows, so search engines see the visible price.
- Pages that read it vary by that cookie: a site that turns on page caching must cache per currency.
