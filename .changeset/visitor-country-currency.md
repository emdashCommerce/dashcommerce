---
"@dashcommerce/core": minor
---

New visitors can start in their own country's currency. Under Settings → Store, a shop with more than one enabled currency can map countries to currencies ("Starting currency by country", saved as `settings:currencyByCountry`, for example `{ "KE": "KES" }`). A new cart starts in the mapped currency for the visitor's country, from Cloudflare's `request.cf.country` or the `CF-IPCountry` header; everyone else starts in the default currency, as before.

An existing cart never changes currency, and shoppers can still switch while their cart is empty. A mapped currency that is later disabled is ignored. Saving checks each code is a two-letter country and each currency is enabled. Prices are not converted: products still need a price in each enabled currency.

`shopperCurrency(Astro.cookies, Astro.request)` now returns the starting currency before a visitor has a cart, so listings match the cart. The starter pages and the core product components pass the request. Calls without a request behave as before. Page caches that vary by the `dashcommerce_currency` cookie should also vary by `CF-IPCountry` once countries are mapped.
