---
"@dashcommerce/core": patch
---

Hosted checkout: the order summary drops the old shipping, tax and total as soon as the shopper saves a new delivery location. Before, it kept them until a new option was chosen, so a location with no rates left a total that no longer applied.
