---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

Admin pages that stacked many sections now use tabs: **Vendors** (Vendors, Applications, Add a vendor), **Reports** (Revenue, Subscriptions, Top products, Top customers) and **Customize skin** (Schemes, Brand colours, Fonts). Settings, Appearance and Storefront text share the same tab bar, with arrow-key movement. Storefront text saves and discards one tab at a time and uses the full page width. Dropdowns draw their chevron clear of the border.

EmDash 0.37 support is restored: the vendor-application limit and the download signing secret no longer call KV methods 0.37 lacks, and the sign-in pages use the configured site URL behind a proxy on EmDash before 1.8. The Lite plugin no longer bundles vendor code it does not use.
