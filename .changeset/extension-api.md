---
"@dashcommerce/core": minor
---

Add an integration events outbox and authorised extension routes so a sibling plugin (print-on-demand) can read paid orders, list variants, and mark an order fulfilled with tracking.

Core writes idempotent `order.paid`, `order.cancelled` and `order.refunded` rows. Extensions authenticate with `X-DashCommerce-Extension-Secret` stored in Settings. EmDash plugins cannot call each other in-process; the HTTP routes are the contract. Existing stores without a secret or tracking fields are unchanged.
