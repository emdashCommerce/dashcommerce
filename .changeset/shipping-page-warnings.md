---
"@dashcommerce/core": patch
---

The Shipping page now warns about set-up that leaves shoppers without usable options: a country covered only by zones limited to a county, postcode or area (with a button to add a country-wide zone), a zone with no countries, and two options in one zone with the same name. It no longer calls a zone with no countries an "everywhere" fallback, because checkout never matches one.
