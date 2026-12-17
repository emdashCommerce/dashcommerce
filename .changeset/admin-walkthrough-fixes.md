---
"@dashcommerce/core": minor
---

Fixes from a walkthrough of the admin on a test store.

- **New products start as a simple, in-stock product.** The products collection wrote its field defaults under `default`, but EmDash reads `defaultValue`, so every default was dropped. A new product opened with an empty Product Type and Stock Status, and saving failed with "Stock Status is required". `defineProductsCollection()` and the starter seed now use `defaultValue`. Plugins can't change field definitions, and EmDash's field editor has no default setting, so an existing store keeps its empty defaults until each field is updated once through EmDash's schema API (`PUT /_emdash/api/schema/collections/products/fields/<slug>` with `{"defaultValue": …}`, as an Admin): `type` `simple`, `stock_status` `instock`, `backorders` `no`, `manage_stock` `true`, `tax_class` `standard`, `featured`, `is_downloadable` and `is_virtual` `false`, `button_text` `Buy now`.
- **The price box takes a normal price.** It shows the currency symbol, so typing 24 meant $24 but was stored as $0.24. It now takes 24.99 and stores 2499, using each currency's decimals (JPY has none, KWD has three). Stored prices are unchanged.
- **Country lists read A to Z by name**, at checkout and in the admin, instead of by ISO code.
- **A "Live stock" section in the product editor** (EmDash 1.8+). Stock Quantity is the starting count; orders and refunds move a live count kept apart from it, so the editor still showed 20 after one sale left 19. The section shows the live count, and each variant's by SKU. The public `stock` route now includes each variant's `sku`.
- **The Customers list no longer labels buyers Guest.** Shoppers buy with their email and nothing links a customer to a login, so every buyer showed as Guest. The Account column and its filter are gone, and `admin/customers` ignores the old `guest` parameter.
