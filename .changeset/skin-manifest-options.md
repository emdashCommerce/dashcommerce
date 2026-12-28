---
"@dashcommerce/core": minor
---

Skins can declare customisation `options` in `dashcommerce-skin.json`. Appearance renders those select and toggle controls from the manifest, and `SkinHead` applies the saved values as HTML `data-*` attributes and CSS tokens so a template that already renders `<SkinHead />` does not need an npm update when a skin adds options.
