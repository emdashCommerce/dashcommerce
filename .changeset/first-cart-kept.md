---
"@dashcommerce/core": patch
---

Fix a new shopper's first item disappearing from the cart. Reading the cart no longer starts a session, so a slow read can't replace the cart the shopper has just added to.
