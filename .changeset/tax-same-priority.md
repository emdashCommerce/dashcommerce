---
"@dashcommerce/core": minor
---

Tax table: at the same priority, only the most specific matching rate applies (postcode, then county or region, then country). Before, every matching rate was added, so a Kenya-wide VAT 16% and a Nairobi 10% rate at priority 1 were both charged in Nairobi; now only the Nairobi rate is. Rates at different priorities still add up, so give a rate that should stack (a state and a county levy, say) a different priority. Two rates that are equally specific at the same priority still both apply. Compound rates are unchanged. The Tax page says this above the rates table.
