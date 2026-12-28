# Templates and skins

Status: draft for review · Applies to: `@dashcommerce/core` 0.5.x and later · Owner: DashCommerce maintainers

This spec defines two ways to change how a DashCommerce store looks, and the manifest each one ships with so it can be listed in the DashCommerce marketplace:

| | **Skin** | **Template** |
|---|---|---|
| What it changes | Colours, type, radius, spacing, small styling details | Page layouts, sections, navigation, the whole storefront design |
| What it is | One CSS file plus a manifest | An npm package with Astro layouts, pages and components plus a manifest |
| How it switches | At runtime, from a store setting. No rebuild | At build time. Change one line in `astro.config` and rebuild |
| Can run sandboxed | Yes, in principle: no code runs | No: it ships Astro components |
| WordPress analogue | A theme's style variation / Customizer preset | A theme |

Both must leave commerce alone: cart, checkout, prices, variants, payments, orders and webhooks are always rendered and run by core. A template or skin that needs to change commerce behaviour is out of scope; that is a plugin.

## 1. Principles

1. **Design only.** Templates compose core's storefront components and islands (`@dashcommerce/core/astro/components/*`, `.../islands/*`). They never copy, fork or re-implement cart, add-to-cart, variant selection, checkout or the subscription portal.
2. **Skins work on every template.** Every template reads the same design tokens (§3), so any skin can restyle any template.
3. **No JavaScript needed to shop.** Navigation, the mobile menu (`<details>`), product pages and the cart page work without JavaScript. Islands enhance; they are not required to browse.
4. **Accessible by default.** WCAG 2.2 AA contrast for text, prices, badges and buttons; visible focus; `prefers-reduced-motion` respected; 44px touch targets on primary actions.
5. **SEO neutral.** Switching a skin or a template never changes URLs, titles, meta descriptions, canonicals, H1s or structured data (Product, Offer, BreadcrumbList, Organization). Preview parameters never reach the canonical.
6. **Versioned against core.** Every template and skin declares the core range it supports and is tested against it.

## 2. Terms

- **Store**: a site running EmDash with `@dashcommerce/core`.
- **Skin**: a set of values for the design tokens in §3, plus optional scoped CSS, identified by an `id`.
- **Template**: an Astro integration that provides the storefront's routes, layouts and components.
- **Manifest**: `dashcommerce-skin.json` or `dashcommerce-template.json`, validated by the JSON schemas in `docs/specs/schemas/`.
- **Listing**: the marketplace entry for a skin, template, payment provider, extension or service (`marketplace-listing.schema.json`).

## 3. Design token contract (v1)

Core's storefront components already read these CSS custom properties (counted from `packages/core/src/astro` on main). v1 documents them as the contract; skins set them, templates use them. Names stay as they are in v1 so nothing breaks; v2 (§11) adds `--dc-*` aliases.

### Colour

| Token | Required | Meaning |
|---|---|---|
| `--bg` | yes | Page background |
| `--bg-2`, `--bg-3` | yes | Raised areas: cards, drawers, inputs |
| `--surface`, `--surface-2` | yes | Panels inside raised areas |
| `--text` | yes | Body text |
| `--text-mid` | yes | Secondary text |
| `--text-muted` | yes | Meta text (must still meet AA on `--bg` and `--bg-2`) |
| `--text-subtle` | no | Decorative text only, never essential information |
| `--accent` | yes | Primary action colour (buttons, links, focus) |
| `--accent-on` | yes | Text on `--accent` (AA against it) |
| `--gold`, `--gold-light`, `--gold-dim` | yes (v1) | Legacy name for the accent family; components use it for prices and highlights. Set `--gold` = `--accent` unless the design separates them |
| `--ember`, `--ember-bg` | yes | Errors, sale prices, destructive actions; `-bg` is the tinted background behind them |
| `--success`, `--success-bg` | yes | Success states; `-bg` is the tinted background behind them |
| `--border`, `--border-mid`, `--border-strong` | yes | Hairlines, dividers, input borders |
| `--border-subtle` | no | Alias of `--border` |
| `--hero-bg` | no | Hero background (any CSS background) |

### Type, shape and layout

| Token | Required | Meaning |
|---|---|---|
| `--font-sans` | yes | UI and body font stack |
| `--font-display` | yes | Headings |
| `--font-mono` | yes | Prices, SKUs, codes |
| `--radius`, `--radius-lg` | yes | Corner radius for controls and cards |
| `--radius-xl` | no | Large panels and hero media |
| `--wide`, `--narrow` | yes | Max content widths |

### Motion

| Token | Required | Meaning |
|---|---|---|
| `--dur` | no | Default transition duration (the starter uses `0.28s`) |
| `--ease`, `--ease-in` | no | Easing curves for entering and leaving |

Core islands fall back to fixed values when an optional token is missing; required tokens have no safe fallback for every colour scheme, so a skin or template that omits one is invalid.

A skin also declares `colorScheme: "light" | "dark"` so the store sets `color-scheme` and form controls match.

## 4. Skins

### 4.1 Files

```
my-skin/
  dashcommerce-skin.json   manifest (schema: dashcommerce-skin.schema.json)
  skin.css                 all rules scoped under html[data-skin="<id>"]
  preview.png              1440×900 screenshot of the reference template with the skin
  README.md
```

Published as an npm package named `@<scope>/dashcommerce-skin-<id>` or `dashcommerce-skin-<id>` (official ones: `@dashcommerce/skin-<id>`), or bundled inside a template.

### 4.2 Rules for `skin.css`

- Every selector starts with `html[data-skin="<id>"]`. The validator rejects anything else (no `:root`, no bare element selectors). The `html` element is part of the scope on purpose: templates built with Astro add a scoping attribute to their own rules, and `[data-skin]` alone loses specificity ties against them (found when porting the demo designs; see `docs/specs/skins/README.md`). Sibling combinators (`+`, `~`) immediately after the skin root are rejected; they would style siblings of `<html>` rather than descendants. Native CSS nesting inside a style rule is rejected.
- It must set every **required** token in §3 on `html[data-skin="<id>"]` itself.
- Beyond tokens it may style elements inside the scope (borders, shadows, button shape, card treatment) and may hide or rearrange the **template's** decorative elements (the validator warns), but must not hide, reorder or change the content of **core** components (`display: none`, `visibility: hidden`, `content:`, `order`, `opacity: 0`, `height: 0`, `pointer-events: none` on core component classes are rejected).
- **The merchant's content is not the skin's to remove.** Media a merchant chose for the page, such as a hero slide's background image, video or embed (`.hero-bg-media`, `.hero-bg-img`, `.hero-bg-video`, `.hero-bg-iframe`) and the same media shown in a side-by-side panel (`.hero-visual-photo`), may be restyled but never hidden (the validator rejects it). Where a template offers layouts, the merchant picks one and every skin styles all of them (§5.1.1).
- `!important` is allowed in v1 (the validator warns). Templates built on the token contract should not need it.
- No `@import`, `@font-face`, `@namespace`, or `@charset`. Fonts are declared in the manifest (`fonts`: an anchored Google Fonts css2 `family=` query, at most three families) so the store loads only the active skin's fonts.
- No JavaScript. No `url()` or `image-set()` except `data:` URIs under 8 KB each (rejected case-insensitively and through CSS hex escapes). Total size ≤ 40 KB uncompressed. `css` in the manifest is a file name in the skin directory, not a path.
- Animations only on `transform` and `opacity`, and every `@keyframes` use is disabled under `prefers-reduced-motion: reduce`.
- The draft checker (`docs/specs/tools/check-skin.mjs`) is a no-dependency linter for CI and authors. **Upload validation** (if stores accept skins as uploads, Q5) must parse and re-serialise CSS with an AST parser (`postcss`) and serve the file as `text/css` with `X-Content-Type-Options: nosniff`. Do not inline uploaded CSS into a `<style>` element (`</style>` breakout).

### 4.3 Activation

- The store sets `data-skin="<id>"` on `<html>` from the store setting `storefront.skin` (§7). The default is the template's own look (`data-skin` absent or `"default"`).
- **Preview:** `?skin=<id>` applies a skin for the current visitor when the visitor is a logged-in admin, or when the store setting `storefront.allowSkinPreview` is on (demo stores). The choice may be kept in a `dc_skin` cookie. Pages rendered with a preview skin keep the canonical URL without the parameter and add `noindex` when the parameter is present.
- The store loads the active skin's CSS and fonts only; inactive skins cost nothing.

### 4.5 Colour schemes and brand colours

Optional, backwards compatible. A skin may declare `colors` and `schemes` so the store admin can restyle it from **Appearance** without editing CSS. Skins that omit both fields keep validating and keep working.

The JSON shape is the v2 sidecar (`skins-v2/{id}/schemes.json` in the marketplace repo). Those files can be pasted onto `dashcommerce-skin.json` as two extra fields:

```json
{
  "colors": [{ "token": "--accent", "label": "Accent", "default": "#c6f36d" }],
  "schemes": [{ "id": "default", "name": "Dark precision", "values": { "--accent": "#c6f36d" } }]
}
```

- **`colors`**: `{ token, label, default }`. `token` is a CSS custom property the skin already sets (`^--[a-z][a-z0-9-]{0,39}$`, so short names such as `--y` and `--k` are allowed). Optional `role` (`brand`, `accent`, `background`, `surface`, `text`, `muted`, `border`, `button-text`) is only for contrast warnings; v2 sidecars omit it and core infers roles from well-known token names (`--bg`, `--text`, `--button-text`, …).
- **`schemes`**: `{ id, name, values }`. Requires `colors`. The scheme whose id is **`default`** (or the first scheme, if none is named `default`) is the skin's current look and the store default. `values` maps tokens to hex, `rgb()`/`rgba()`, or `hsl()`/`hsla()` only. No `url()`, `var()`, `calc()`, comments or quotes.

At least cover brand/primary, accent, background, surface, text, muted text, border, and button text (`--button-text` / `--accent-on`). v2 also lists button background, focus, danger and success.

**Storage.** `{ skinId, schemeId, overrides }` in the plugin setting `storefrontSkinColors`. Colours are checked again on write (hex/rgb/hsl only). Applied only while that `skinId` is the active or previewed skin.

**Rendering.** After the skin stylesheet, `SkinHead` emits a small scoped block `html[data-skin="<id>"]{--token:value}` when the selection differs from scheme `default`. The same text is served from `GET skins/colors?id=<id>&v=<hash>` as `text/css` with `nosniff` and a year's cache when `v` matches. Generating the block is a map merge (no CSS parse). Default scheme and no overrides: nothing is emitted, so existing stores do not change.

v2 marketplace skins (`calm-v2`, `bold-v2`, `precision-v2`) should copy `schemes.json` onto the manifest. The built-in skins (v2 designs since core 0.12) ship the same shape: four schemes, id `default` first.

### 4.4 Distribution

Decided: **uploads first** (Q5), then npm.

- **Upload in the admin** (primary): the store owner uploads a skin (a zip of `dashcommerce-skin.json`, the CSS and the preview) in the EmDash admin. The store validates it (§4.2, with the AST parsing and serving rules above), keeps it in storage, and lists it next to the built-in skins. No npm install, no rebuild, no code runs. Buying a skin in the marketplace ends with this zip. The loader therefore reads skin records at request time rather than importing skin modules at build time.
- **npm package** (for developers): install and register it in the DashCommerce integration options (`skins: [calmSkin]`), then choose it in settings. It is stored and served the same way as an upload.
- **EmDash plugin registry** (target): a skin has no code, so it is a candidate for a sandboxed EmDash plugin installable from the admin, like DashCommerce Lite. This depends on EmDash letting a sandboxed plugin contribute public, scoped CSS; see open question Q1.

### 4.6 Customisation options

Optional, backwards compatible. A skin may declare `options` so the store admin can change layout or style switches from **Appearance → Customize** without a core or template npm update. Skins that omit the field keep validating. At most 32 option definitions.

```json
{
  "options": [
    {
      "id": "headerLayout",
      "label": "Header layout",
      "type": "select",
      "attr": "data-header-layout",
      "token": "--header-layout",
      "default": "split",
      "group": "Layout",
      "choices": [
        { "value": "split", "label": "Split" },
        { "value": "stacked", "label": "Stacked" }
      ]
    },
    {
      "id": "stickyHeader",
      "label": "Sticky header",
      "type": "toggle",
      "attr": "data-sticky-header",
      "default": false,
      "group": "Layout"
    }
  ]
}
```

- **`id`**: camelCase or kebab-case (`^[a-zA-Z][a-zA-Z0-9-]{0,39}$`). Unique in the skin. No leading or trailing whitespace.
- **`type`**: `select` (pill buttons, or a dropdown when there are more than 8 choices) or `toggle`.
- **`attr`**: optional `data-*` name (`/^data-[a-z0-9-]+$/`) set on `<html>`. `data-skin` is reserved for the active skin id.
- **`token`**: optional CSS custom property (`/^--[a-z0-9-]+$/`) emitted in a scoped `html[data-skin="<id>"]{…}` block.
- **`choices`**: required for `select` (1–24). Values are short strings without `{};<>` or quotes, so an untrusted zip cannot inject HTML or CSS.
- **`default`**: a choice `value` for `select`, or a boolean for `toggle`.

**Storage.** `{ [skinId]: { [optionId]: string | boolean } }` in the plugin setting `storefrontSkinOptions`. Written through `POST admin/skins/options` (admin-only) and checked against the skin's declared options. `reset: true` drops that skin's overrides. Applied only while that skin is active or previewed.

**Rendering.** `getActiveSkin` / `resolveStorefrontSkin` overlays saved values on the manifest defaults (`skin.options`, `skin.optionAttrs`, `skin.optionCss`). `SkinHead` emits option tokens in a `<style>` after the colour overrides, and a tiny inline script that sets any missing `data-*` attributes on `document.documentElement`, so existing templates that only render `<SkinHead />` pick the options up. Layouts may also spread `skinOptionHtmlAttrs(skin)` onto `<html>`.

## 5. Templates

### 5.1 Package

```
@<scope>/dashcommerce-template-<id>/
  dashcommerce-template.json   manifest (schema: dashcommerce-template.schema.json)
  src/index.ts                 export default function template(options): AstroIntegration
  src/layouts/Shop.astro       root layout
  src/pages/...                route entry points (injected, see 5.3)
  src/components/...
  src/styles/tokens.css        default token values ([data-skin="default"], :root fallback)
  skins/                       optional bundled skins (each a §4 skin)
  screenshots/                 home, collection, product, cart at 1440 and 390
  README.md
```

`peerDependencies` must include `@dashcommerce/core` with the same range as the manifest's `core` field, plus `astro` and `emdash`.

### 5.1.1 Leaving room for skins

- Layout choices belong to the merchant, not the skin. The starter's hero slides have a **Layout** field: *Full width* (text over the slide's image, video or gradient), *Side by side* (text left, the slide's own image or video in a panel right, or the featured product when it has none) and *Auto* (full width with media, side by side without). The template marks each slide `hero-layout-full` or `hero-layout-split`, and a skin styles both; it must not force one layout on every slide.
- The starter's hero also has per-slide **text panel** fields. Defaults keep the previous look (`card`, `auto`, `left`). The template puts the resolved values on both `.hero-slide` and the copy box (`.hero-copy.hero-panel`) as data attributes; skins style every combination and must not remove the hooks or force one combination on every slide.

  | Attribute | Values | Default | Meaning |
  |---|---|---|---|
  | `data-hero-panel` | `card` \| `none` | `card` | `card`: background behind eyebrow, headline, body and buttons. `none`: no fill; a text shadow keeps copy readable over a photo |
  | `data-hero-width` | `auto` \| `narrow` \| `wide` \| `full` | `auto` | `auto`: `min(100%, 45rem)` (720px) then wrap. `narrow` 22rem, `wide` 48rem, `full` 100%. `.hero-copy` uses a definite width so `container-type: inline-size` can size the headline; `fit-content` plus size containment collapses the box |
  | `data-hero-align` | `left` \| `center` \| `right` | `left` | Where the panel sits in the slide |

  Stable selectors (use these, not generated class hashes): `.hero-copy`, `.hero-panel`, `.hero-headline`, `.hero-eyebrow`, `.hero-sub`, `.hero-cta-row`. Example: `html[data-skin="<id>"] .hero-copy[data-hero-panel="card"]` and `html[data-skin="<id>"] .hero-copy[data-hero-panel="none"]`.

  `.hero-copy` is a container (`container-type: inline-size`). The template sets `--hero-panel-max` and `--hero-headline-size: clamp(1.75rem, max(0.9rem + 3.5vw, 8cqi), min(4.5rem, 8.5cqi))` so the longest word fits before wrapping. Skins should restyle via those variables (or `[data-hero-width]`) rather than a fixed `max-width` or a viewport-only `font-size` on `.hero-headline`. The headline uses `hyphens: auto` (follows `html[lang]`) and `overflow-wrap: break-word` only as a last resort.
- Rules that exist only for the template's default look, and that a skin may need to undo, are scoped `html:not([data-skin])`, so they switch off when any skin is active. Prefer a merchant-facing choice (like the Layout field) over default-only rules where the difference is really content.
- Avoid inline `style` attributes for colours and backgrounds; use tokens, so skins can change them without `!important`.
- Decorative placeholder markup (such as drawn product art for products without photos) belongs to the template, hidden by default; skins only style it.

### 5.2 Required pages

A template provides every route below. Each must render the listed core components or islands for the commerce parts.

| Route | Purpose | Core parts it must use |
|---|---|---|
| `/` | Home | `ProductGrid` or `ProductCard` for any product listing |
| `/shop`, `/shop/[slug]` | Catalogue and shop pages | `ProductGrid` / `ProductCard` |
| `/category/[slug]`, `/tag/[slug]` | Collections | `ProductGrid` / `ProductCard` |
| `/products/[slug]` | Product page | `ProductDetails`, `AddToCartButton` (or `AddToCartIsland`), `ReviewsList` if reviews are on |
| `/cart` | Cart | `CartPage` |
| `/checkout`, `/checkout/success`, `/thank-you/[draft]` | Checkout and confirmation | `CheckoutForm` / `HostedCheckoutForm`, `CheckoutSidebar`, `OrderSummary` |
| `/account`, `/orders/lookup` | Customer area | core account and order lookup components |
| `/subscriptions/[token]` | Subscription portal | `SubscriptionPortal` |
| `/blog`, `/blog/[slug]` | Content (optional, `pages.blog: false` to omit) | none |
| `404` | Not found | none |

Every layout also renders `CartDrawer`, the currency switcher when multi-currency is on, and a header with a cart count that links to `/cart` (so it works without JavaScript).

### 5.3 Install and switch

A template is an Astro integration that injects its routes:

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { dashcommerce } from "@dashcommerce/core";
import shelf from "@acme/dashcommerce-template-shelf";

export default defineConfig({
  integrations: [
    emdash({ plugins: [dashcommerce()] }),
    shelf({ blog: true }),
  ],
});
```

- **New store:** `npm create @dashcommerce@latest -- --template @acme/dashcommerce-template-shelf` scaffolds a project with that template and its demo content.
- **Existing store:** install the package, replace the previous template in `integrations`, rebuild. Content, products, orders and settings are untouched because they live in EmDash and core.
- **Overrides:** a store can override any template page by adding a file at the same path in `src/pages/`; the store's file wins. (Behaviour of Astro when a file route and an injected route collide must be confirmed and, if needed, the template integration skips injecting routes that exist in the project. See Q2.)
- The starter (`@dashcommerce/starter`) becomes the reference template, `@dashcommerce/template-obsidian`, once this lands.

### 5.4 Template settings

The manifest's `settings` array declares what a merchant can change in the admin without code: logo, colour tokens, fonts, homepage sections, announcement text, social links. Types: `text`, `textarea`, `url`, `image`, `color` (maps to a token), `select`, `boolean`, `number`, `sections` (an ordered list of section ids from the manifest's `sections`). Values are stored under `template.<templateId>.<key>` (see §7) and passed to layouts.

## 6. Manifests

The schemas live in `docs/specs/schemas/` and are the source of truth; this table summarises them.

### Skin: `dashcommerce-skin.json`

| Field | Type | Notes |
|---|---|---|
| `id` | string | `^[a-z][a-z0-9-]{1,39}$`, unique per store |
| `name` | string | Shown in the admin and marketplace |
| `version` | semver | |
| `core` | semver range | e.g. `">=0.5.0 <0.7.0"` |
| `tokenContract` | `1` | The §3 version it targets |
| `colorScheme` | `light` / `dark` | |
| `fonts` | string | Anchored Google Fonts css2 `family=` query, optional, at most three families |
| `swatch` | `[bg, text, accent]` | Hex colours for pickers |
| `css` | file name | Default `skin.css`; must stay in the skin directory |
| `preview` | path | 1440×900 image |
| `colors` | array | Optional. `{ token, label, default }` (v2 sidecar shape). Optional `role` for contrast warnings; omitted on v2 sidecars. |
| `schemes` | array | Optional. Requires `colors`. `{ id, name, values }`. Scheme id **`default`** is the skin's current look. Hex / rgb() / hsl() only. |
| `options` | array | Optional. `{ id, label, type, default, choices?, attr?, token?, group?, description? }`. `type` is `select` or `toggle`. Omit for skins with no extra controls. |
| `description`, `author`, `license`, `homepage` | | |

### Template: `dashcommerce-template.json`

| Field | Type | Notes |
|---|---|---|
| `id`, `name`, `version`, `core`, `tokenContract` | | As for skins |
| `astro`, `emdash` | semver range | Supported versions |
| `pages` | object | Which optional routes are included (`blog`, `account`) |
| `sections` | array | Homepage sections the merchant can order: `{ id, name }` |
| `settings` | array | §5.4 settings: `{ key, type, label, default, options?, token? }` |
| `skins` | array | Ids of bundled skins; the first is the default |
| `demoContent` | path | Optional EmDash seed for the demo |
| `screenshots` | object | Paths keyed by page and width |
| `description`, `author`, `license`, `homepage` | | |

### Marketplace listing: `marketplace-listing.schema.json`

One record per marketplace item: `type` (`skin`, `template`, `payment`, `extension`, `service`), `slug`, `name`, `summary`, `package` (npm name, if any), `price` (`{ amount, currency, interval }` or free), `license`, `vendor`, `compatibility` (core range), `demoUrl`, `docsUrl`, `screenshots`, `status` (`available`, `coming-soon`), `official` (boolean).

## 7. Core changes needed

Status as of the skin loader v1 (`@dashcommerce/core` 0.8): done items are ticked.

- [x] **1a. Skin settings.** `settings/schema.ts` validates `storefrontSkin` (the spec's `storefront.skin`; `""` is the template default, and the id must be a built-in or uploaded skin) and `allowSkinPreview` (`storefront.allowSkinPreview`, default off). Both are admin-only. Colour selection is `storefrontSkinColors` (`{ skinId, schemeId, overrides }`), written through `POST admin/skins/colors` (admin-only) and applied by `getActiveSkin` / `SkinHead`. Option overrides are `storefrontSkinOptions` (`{ [skinId]: { [optionId]: value } }`), written through `POST admin/skins/options`.
- [ ] **1b. Template settings.** `template.<id>.*`, validated against the active template's manifest.
- [x] **2a. Skin store.** Built-in skins (calm, bold, precision, generated from `docs/specs/skins`) plus skins uploaded in the admin (**Appearance**, as JSON or a `.zip`), kept in the `skins` storage collection. Uploads are checked with core's port of `check-skin.mjs` (`packages/core/src/skins/validate.ts`), parsed and re-serialised with postcss, and served from the public `skins/css` route as `text/css` with `nosniff`. Core exposes `getActiveSkin(Astro)` for layouts and reads skins at request time.
- [ ] **2b. npm skin registry.** `dashcommerce({ skins: [...] })` accepting skin modules (`{ manifest, css }`), stored and served like uploads.
- [x] **3. `<html data-skin>` helper.** `@dashcommerce/core/astro` exports `SkinHead.astro` (the skin's fonts and stylesheet link) and `getActiveSkin`, which applies the preview rules in §4.3 (`dc_skin` cookie, `?skin=default`); the layout sets `data-skin` and `color-scheme` from its result, and `withoutSkinParam` / `hasSkinPreviewParam` keep previews out of canonicals and indexes. The starter's `Shop.astro` uses them.
- [ ] **4. Template helper.** `defineTemplate({ manifest, routes })` in `@dashcommerce/core/template` returns an Astro integration that injects the routes, skips any the project already defines, and checks the core range.
- [ ] **5. Validator CLI.** `npx dashcommerce check-template <dir>` and `check-skin <dir>`: schema validation, required tokens, scoped selectors, size budgets, and (for templates) that every required route renders the required core parts. Runs in CI and in marketplace review. (The skin rules already run in core for uploads; the CLI is not published yet.)
- [ ] **6. Starter as reference.** Move the starter's styles onto the token contract and publish it as `@dashcommerce/template-obsidian`.

## 8. Quality bar for listing

Automated (the validator plus the design-skills scripts):
- Screenshots of home, a collection, a product with variants, the cart with an item and the open mobile menu, at 1440px and 390px.
- No horizontal scroll and no console errors on any of them.
- Mobile menu opens and closes without JavaScript; cart drawer opens with an item in it.
- axe: no serious or critical contrast issues.
- SEO snapshot identical to the reference template for the same content (titles, canonicals, H1s, JSON-LD).
- Size budgets: skin CSS ≤ 40 KB; template CSS ≤ 120 KB per page; no more than three font families per skin.

Manual: a short code review of templates (anything touching checkout gets a second reviewer) and a visual check of the demo.

## 9. Marketplace

Listings live at `dashcommerce.dev/marketplace`, grouped by type: Templates, Skins, Payments, Extensions, Services. The marketplace will itself run on DashCommerce once paid items and third-party sellers arrive.

Phases:
1. **Official, free:** the three demo-store designs as skins (Calm shelf, Bold blocks, Dark precision), the payment providers, and the migration service. Static catalogue built from listing records.
2. **Paid, official:** premium templates and services. Digital downloads with licence keys; updates while the licence is active.
3. **Third-party sellers:** vendor onboarding, review queue (§8), automatic payouts through DashCommerce's marketplace features.

## 10. Versioning

- Skins and templates follow semver. A change to the token contract or required pages is a major version of this spec (`tokenContract: 2`), announced at least one core minor release ahead.
- Core keeps reading v1 token names for at least two minor releases after v2 ships.
- The marketplace hides an item whose `core` range excludes the latest core release, and shows a "Works with core x.y" badge on the rest.

## 11. Open questions

- **Q1.** Can a sandboxed EmDash plugin contribute public CSS (a skin) to the storefront, and how is it scoped and cached? If not, skins ship as npm packages only.
- **Q2.** Astro's behaviour when an injected route and a project file route share a path: confirm that the project file wins, or have `defineTemplate` skip injecting routes the project defines.
- **Q3.** Token contract v2: introduce `--dc-*` names (`--dc-accent`, `--dc-bg`…) with v1 names as aliases, and retire `--gold`/`--ember` as names.
- **Q4.** Paid licences: licence keys checked at install, or a private npm registry? Phase 2 decision.
- **Q5 (decided).** Stores take skins as **uploads** in the admin, and npm packages second (§4.4). Validation parses and re-serialises the CSS with `postcss`; the file is served as `text/css` with `X-Content-Type-Options: nosniff`, never inlined into `<style>`. "Templates" keep that name.
