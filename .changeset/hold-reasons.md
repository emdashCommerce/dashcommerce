---
"@dashcommerce/core": patch
---

The admin order page says why a paid order is on hold: a payment that doesn't match the order total (with both amounts), a payment in another currency, or stock that ran out before the payment arrived, so not all of it was taken. Each recorded reason gets its own line with what to do next; if the provider didn't report the payment's currency or amount, the line leaves that figure out rather than hiding the reason. Orders staff put on hold by hand show no notice, and the notice goes once the order leaves on-hold. The reasons come from a new `holdReasons(order)` helper that reads the flags checkout already stores.
