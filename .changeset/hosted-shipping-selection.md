---
"@dashcommerce/core": patch
---

Require an available delivery rate after hosted checkout reprices the cart. Downloadable products can still require shipping, and a physical product bundled with a file keeps its download grant.

Expose cart delivery destinations for checkout forms using the current currency, available methods, and configured region precedence.

Release the stock lock immediately if checkout cannot save its initial draft.
