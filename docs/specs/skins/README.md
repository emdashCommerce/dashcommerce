# Reference skins

The three storefront designs from the DashCommerce demo store, ported to the skin format in `../templates-and-skins.md` (§4). They are the first real test of the spec, and the fixtures the skin loader will be built against.

| Skin | Folder | CSS | Colour scheme |
|---|---|---|---|
| Calm shelf | `calm/` | 28 KB | light |
| Bold blocks | `bold/` | 32 KB | light |
| Dark precision | `precision/` | 28 KB | dark |

Each folder has `dashcommerce-skin.json` (validates against `../schemas/dashcommerce-skin.schema.json`) and `skin.css`. Manifests declare `colors` (the tokens a merchant may change) and four `schemes`; the first scheme is the look in `skin.css`, so existing stores do not shift when they upgrade.

## How they were made

1. The CSS the demo store actually serves was downloaded and every rule under `html[data-template]` / `html[data-template="<id>"]` was extracted with postcss, keeping its `@media` and `@supports` wrappers and only the `@keyframes` it uses.
2. Selectors were rescoped to `html[data-skin="<id>"]`.
3. Required tokens the demo inherited from the starter (`--ember-bg`, `--success-bg`, `--wide`, `--narrow`) were added, taking each skin's own `--ember` and `--success` at 12%.

## How they were checked

- `node docs/specs/tools/check-skin.mjs docs/specs/skins/*`: the draft §4.2 validator (no dependencies). All three pass with no errors.
- Visual check against the live demo: home, shop, a collection, a product and the cart, at 1440px and 390px, for all three skins. 30 comparisons; every one was within 0.06% of the demo (most 0.00% to 0.03%).

## What the port taught us

| # | Finding | Change |
|---|---|---|
| 1 | Scoping as `[data-skin="<id>"]` loses specificity ties against Astro's scoped template rules (they carry a `[data-astro-cid-…]` attribute). The demo's `html[data-template]` won them only because of the `html` element. | Spec §4.2: skins scope every selector as `html[data-skin="<id>"]`. Checker updated. |
| 2 | The demo's base theme steps aside when a design is active with rules like `html:not([data-template]) .hero-bg-image .hero-visual { display: none }`. Without the matching `:not([data-skin])`, a skin cannot bring the hero photo back. | Spec §5: template rules that exist only for the default look are scoped `html:not([data-skin])`. The starter needs this change before the loader ships. |
| 3 | No skin hides or reorders a **core** component. All three do hide **template** decorations (hero geometry, image overlays, slider progress bar): 8–10 rules each. | Spec §4.2: hiding template elements is allowed (the checker warns); hiding or reordering core components stays an error. |
| 4 | 40–56 `!important` declarations per skin, mostly to beat inline styles and Astro-scoped rules in the starter. | Allowed for v1 (warning). Moving the starter onto tokens (and dropping inline background styles) should remove most of them. |
| 5 | Placeholder product art (`.tpl-art`) is markup the demo added to the starter, hidden by an unscoped `.tpl-art { display: none }`. A skin can't add markup. | Art stays a template feature: the starter gets the `ProductArt` component and the default-hidden rule; skins only style it. The unscoped rule was dropped from the skins. |
| 6 | The starter's hero slider keeps auto-advancing with `prefers-reduced-motion: reduce`. | Starter fix, separate from skins (spec §1.4 already requires it). |
| 7 | The demo's skins hid the slide's background image or video (`.hero-bg-media`) and forced every slide side by side. On a real store that throws away the merchant's hero photo or video. The checker missed it because it treated the media as a template decoration. | Hero slides get a **Layout** field (Auto, Full width, Side by side) in the starter; the skins style both layouts (full width puts the copy on a card in the skin's style over the merchant's media); the checker rejects hiding hero media (`MERCHANT_CONTENT_CLASSES`). |

## Before the loader

- Findings 2, 5, 6 and the starter half of 7 are in the starter (`ProductArt`, the reduced-motion slider and the hero **Layout** field, which replaces the `html:not([data-skin])` hero rules).
- Decide where the active skin is stored (`storefront.skin` setting vs a stored record) and how skins are delivered (see the open questions in the spec and the note on uploads below).

## Note on delivery

These skins are pure data: a JSON manifest and one CSS file, no code. That means a store could take a skin as an **upload** in the admin (validated with the same checks as `check-skin.mjs`) and keep it in storage, with no npm install and no rebuild. That is worth deciding before the loader is designed, because it changes the loader from "import skin modules at build time" to "read skin records at request time".
