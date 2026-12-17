---
"@dashcommerce/core": minor
---

Let store admins restyle a skin from Appearance: pick a named colour scheme, or set brand colours per token.

Skins may declare optional `colors` and `schemes` on `dashcommerce-skin.json` in the v2 sidecar shape (`{ token, label, default }` and `{ id, name, values }`). Scheme id `default` is the skin's own look, so existing stores do not change until a merchant saves a scheme or override. Values are hex, rgb() or hsl() only. `SkinHead` emits a small scoped `html[data-skin]{--token:…}` block after the skin CSS. Built-in Calm, Bold and Precision each ship four schemes.
