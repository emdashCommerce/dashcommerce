---
"@dashcommerce/core": patch
---

Shipping zones can list delivery areas (towns, districts or estates), so a shop can charge Westlands one rate and the rest of Nairobi another where postcodes aren't used. Areas match the address's town without case, accents or extra spaces, and an area zone wins over a postcode, region or country zone at the same order. Hosted checkout offers the areas in an Area list where zones name them, with "Somewhere else" for the rest, and fills in the town from the chosen area. `cart/shipping-location`, `cart/shipping-address` and `cart/contact` take an optional `area`, stored as the shipping address's city, and `cart/shipping-regions` lists the areas by country and region.
