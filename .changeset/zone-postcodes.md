---
"@dashcommerce/core": patch
---

Shipping zones can list postcodes, so a shop can charge a city rate next to a country-wide one (Nairobi's 00100–00200 inside Kenya, Lisbon's 1000–1999 inside Portugal). Each country in a zone takes prefixes (`00100`, `SW1`), digit ranges (`1000-1999`) or outward codes (`SW1 `, which leaves out SW10). A postcode zone wins over a region or country zone at the same order; an address without a postcode gets the region or country rate. `cart/shipping-location`, `cart/shipping-address` and `cart/contact` now refuse a ship-to postcode that is longer than 16 characters or holds anything but letters, digits, spaces and hyphens.
