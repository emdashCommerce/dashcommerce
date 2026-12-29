---
"@dashcommerce/core": patch
---

Fix the add-to-cart button re-rendering for ever on a product page that passes no `variants`. The default was a new empty array on each render, so the effect that copies the prop into state ran, set state and rendered again.
