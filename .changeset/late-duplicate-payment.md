---
"@dashcommerce/core": patch
---

A payment for an earlier checkout attempt that arrives after a later attempt from the same cart was already paid now creates an on-hold order instead of a second normal one. The order records `metadata.duplicateOfOrderId`, gets no download links, and its stock is taken as usual so a full refund with Restock items puts the stock back. Checkout drafts now carry `checkoutStartedAt`, core keeps one `cart-paid:<sessionId>` record per cart session that has paid (never removed), and the admin order route returns `duplicateOf` (the first order's id and number) for the hold-reasons notice, which links to that order. Drafts made before this change and counter sales are never flagged. Setting a paid on-hold order to Processing now issues its download links when it has none, so releasing a payment or duplicate hold no longer leaves the shopper without them.
