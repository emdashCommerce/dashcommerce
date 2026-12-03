---
"@dashcommerce/core": patch
---

Paid orders now lower live stock on EmDash 1.6. Plugin `content.update` on a revisioned products collection stages a draft and leaves the published row unchanged, so sales that wrote `stock_quantity` there never moved what checkout reads. Live on-hand is kept in a new `stock_levels` plugin collection. The product's published `stock_quantity` (and a variant's `stockQuantity`) is the merchant-set starting number; publishing a new value resets the count. Existing shops pick this up on the next sale with no migration. Writes use compare-and-set when the host provides it, and fall back to `put` on EmDash 0.37. Refund and cancel restock put back only units the order actually took.
