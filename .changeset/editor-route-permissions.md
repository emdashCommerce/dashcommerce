---
"@dashcommerce/core": patch
---

Editors can open the admin pages. Admin routes that Editors use now declare EmDash's `plugins:read` permission, so EmDash no longer refuses them with "Insufficient permissions". Refunds, payment settings, vendor payouts (including the marketplace switch and the platform fee in Settings), subscription changes and marking an order refunded stay with Admins. Editors can now edit coupons, shipping and tax rates, the tax mode and currencies, and set other order statuses, none of which moves money.
