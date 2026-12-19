---
"@dashcommerce/core": minor
---

Shipping zones that name regions now work at hosted checkout. Zones could already list regions within a country (a Nairobi City zone next to a Kenya-wide one), but checkout never asked for one from the zone's list and the admin couldn't enter them, so a region rate rarely applied.

- **Checkout.** When a zone names regions in the chosen country, `HostedCheckoutForm` shows a required select of those regions by name plus "Elsewhere". In other countries the optional free-text "State or region" box stays, for region tax rates. A new public `cart/shipping-regions` route lists the regions the zones name, by country.
- **Matching.** Among matching zones with the same `order`, one that names the address's region wins over one that covers the whole country, so a Nairobi zone works next to a Kenya zone on the default order. A lower order still wins first.
- **Region codes.** Regions are the ISO 3166-2 subdivision part (`30` for Nairobi City, `KE-30`). `cart/shipping-location`, `cart/shipping-address` and `cart/contact` take `KE-30` as `30`, and a county or state name the shop knows ("Nairobi") as its code. In a country whose zones name regions, a region no zone names is kept when it is a real region (Mombasa stays `28`) and otherwise stored as no region; either way it gets the country-wide rate, as "Elsewhere" does, and is never refused. Without a `region` field, `cart/shipping-location` keeps the cart's region if the country is unchanged and drops it if not.
- **Admin.** The zone editor adds regions to each country of a zone, by name for Kenya's counties and the US states and as codes elsewhere. Editing a zone no longer drops its regions.
- **Table tax** compares regions the same way on both sides, so a rate saved as "Nairobi", "KE-30" or "30" applies to an address stored as `30`.
- **Stripe orders** keep the region the cart priced shipping on, not Stripe's free-text state; with no cart region, a state name the shop knows is stored as its code.

Shops without regional zones see no change.
