---
"@dashcommerce/core": minor
---

Allow hosted checkout forms to offer configured payment providers. Explicit provider selections must be registered and have both a secret key and webhook secret configured. Checkout binds the selected provider to the draft and returns a buyer-readable conflict if the selection is unavailable.
