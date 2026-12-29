---
"@dashcommerce/core": patch
---

`extension/orders` and `extension/events` return every row when followed page by page. Both read a page of up to 100 rows, returned the first `limit` of it, and gave the cursor for the next page, so with the default limit of 50 the other rows were never returned; `since` was only applied after the page was read. The time, the order and the limit are now part of the storage query. Pages come oldest change first across the whole list, not only within one page.
