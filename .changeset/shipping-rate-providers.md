---
"@dashcommerce/core": minor
---

Let a sibling plugin register a live shipping rate provider for the cart items it owns (print-on-demand). Mixed carts add those quotes to the merchant's own rates. Timeouts fall back to the merchant flat rate. Successful quotes are cached per cart hash. Stores with no provider are unchanged.
