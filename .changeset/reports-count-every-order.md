---
"@dashcommerce/core": patch
---

The revenue, top products, top customers and MRR reports count every order, line, customer and active subscription. They asked storage for 1,000 rows, but EmDash returns at most 100 a query, so a store past that saw figures for only part of its orders, without a warning. They now read page by page, as the dashboard revenue widget does.
