---
"@dashcommerce/core": minor
---

Skin loader (v1). A skin restyles the storefront at runtime, with no rebuild (docs/specs/templates-and-skins.md §4).

- Three built-in skins ship with core: Calm shelf (`calm`), Bold blocks (`bold`) and Dark precision (`precision`).
- New **Appearance** admin page: activate a skin or go back to the template's default look, preview a skin in a new tab, upload a skin (a `.zip`, or its `dashcommerce-skin.json` and CSS file), delete uploaded skins, and let any visitor preview skins with `?skin=<id>` (for demo stores).
- Uploads are checked with the same rules as `docs/specs/tools/check-skin.mjs` (scoped selectors, required tokens, 40 KB limit, no `@import`/`url()`/`</style>`, no hiding core components or the merchant's hero media), then parsed and re-serialised with postcss. Only the re-serialised CSS is stored, and it is served from `skins/css` as `text/css` with `X-Content-Type-Options: nosniff`, never inlined into the page.
- New settings `storefrontSkin` and `allowSkinPreview` (admin-only), and a `skins` storage collection.
- `@dashcommerce/core/astro` exports `getActiveSkin(Astro)`, `SkinHead`, `withoutSkinParam` and `hasSkinPreviewParam` for layouts. Signed-in admins can always preview with `?skin=<id>`; the choice is kept in a `dc_skin` cookie and `?skin=default` clears it.
- `postcss` and `fflate` are new dependencies (both run on Cloudflare Workers and Node).
