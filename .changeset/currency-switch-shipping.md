---
"@dashcommerce/core": patch
---

Switching the cart's currency now drops a shipping option chosen in the old currency. Before, a shopper who chose shipping, emptied the cart and switched currency got a currency mismatch error on every add until they switched back. `cart/shipping-methods` quotes again in the new currency.
