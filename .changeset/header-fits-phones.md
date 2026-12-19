---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

The storefront header fits on phones and tablets when the cart has items.

- Core's cart button stays on one line ("Cart (2)" no longer wraps into a tall pill), and at 480px and below it shows a cart icon and the count instead of the word. The button keeps its "Cart" label for screen readers. New classes: `dc-cart-trigger__icon`, `dc-cart-trigger__label`, `dc-cart-trigger__count`.
- Core's currency picker hides its "Empty your cart to change currency." hint visually at 600px and below, where a header row has no room for it. The hint stays in the page for screen readers (the select's `aria-describedby` still points at it), and the select's title carries the same words.
- The starter header hid the picker's label with a class the picker no longer renders, so "CURRENCY" overlapped the announcement bar on phones. It now hides `dc-currency-switcher__label`, and below 1100px it keeps the hint for screen readers only, so the cart is never pushed off-screen. The menu button and the header actions no longer shrink, and on phones a long shop name ends in an ellipsis instead.
