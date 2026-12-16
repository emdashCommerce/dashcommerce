---
"@dashcommerce/core": minor
---

Require an available delivery rate after hosted checkout reprices the cart. A physical product bundled with a file still requires delivery and keeps its download grant; grant issuance no longer depends on `isDigital`.

Existing shops: downloadable products with Virtual turned off now require a delivery option. Turn Virtual on for download-only products that should not ship.

Expose cart delivery destinations for checkout forms using the current currency, available methods, and configured region precedence.
