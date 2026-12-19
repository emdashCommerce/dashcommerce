---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

The embedded (Stripe Elements) checkout asks for the county and area from lists, as hosted checkout does, wherever shipping zones name them. Each choice re-quotes shipping, so the order summary shows the options for that place before the shopper continues. A chosen area is the town, as on hosted checkout. Countries with no named regions keep the free-text box. A returning or signed-in shopper's saved county and area are selected for them. The lists are in a new `@dashcommerce/core/astro/location-picker` module that takes the page's storefront text. The admin's "Ship to" line now names the region ("Nairobi City", not "30").
