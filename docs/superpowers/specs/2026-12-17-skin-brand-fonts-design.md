# Brand fonts for skins (design)

## Why

Merchants want their brand's fonts on the store. Today a skin's fonts are fixed in its manifest, and the only way to change them is to upload a different skin.

## Goal

In Appearance → Customize, the merchant sets a **heading font** and a **body font** for the skin. They pick each from a searchable dropdown of Google Fonts and see a preview before saving. "Skin's own font" keeps what the skin ships.

## Non-goals

- Uploaded font files (licensed fonts not on Google). Later, if a merchant asks.
- A third slot for monospace, or italics. The browser synthesises italics.
- Drawing each dropdown item in its own font. That would load up to 1,961 fonts while scrolling.
- Previewing the full store before saving. "View store" covers that after saving.

## Anti-goals

- Nothing a merchant sends reaches CSS or HTML unless it is a name from the bundled list.
- A font Google later removes must never break the store. The text falls back and the page still renders.
- No new network host for the plugin. Only visitors' browsers (and the preview frame) talk to Google, as they already do for skin fonts.

## Approaches

| | What | Trade-off |
|---|---|---|
| Free-text name, no check | Merchant types a name | A typo silently shows the skin's font. Rejected. |
| Free-text name, server checks with Google | Adds `fonts.googleapis.com` to every store's allowed hosts | No preview. Superseded. |
| **Bundled list + dropdown + preview frame (chosen)** | Google's family list ships in core. A plugin route serves a small preview page shown in a frame. | The list is frozen per release (a script refreshes it). One more route serving HTML. |

Uploads (B) stay a later step, as Tim picked ("C: Google now").

## Findings that shape this

- **The admin's security policy blocks Google** (EmDash `buildEmDashCsp`). It sets `default-src 'self'`, `style-src 'self' 'unsafe-inline'`, `connect-src 'self'` (plus registry and storage), and `frame-src 'self' https:`. So admin pages can't load Google styles or fonts, or fetch from Google.
  - Plugin routes (`/_emdash/api/plugins/…`) don't get that policy.
  - Frames from the store's own origin are allowed.
- **Weights:** asked the way a browser asks, Google accepts `:wght@400;500;600;700;800;900` for every family tried, including single-weight fonts like Pacifico (verified with a browser user agent). An unknown family is rejected, so its stylesheet simply fails to load.
- **The list:** Google's metadata (`https://fonts.google.com/metadata/fonts`) lists 1,961 families in five categories: Sans Serif, Serif, Display, Handwriting, Monospace. Names plus categories come to about 41 KB, about 12 KB compressed.
- **Names with digits:** 58 names have a word starting with a digit ("Exo 2", "Baloo 2"). The skin manifest's `FONT_NAME` pattern rejects those, so brand fonts don't reuse that pattern.

## How it works

**Font list.** `packages/core/src/astro/google-fonts.generated.ts` holds `[family, category]` pairs.
- A script, `packages/core/scripts/update-google-fonts.ts`, writes it from Google's metadata and keeps only names matching `^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$` and at most 60 characters long.
- The release checklist gets a line: run the script and commit any changes.

**Saved selection.** `storefrontSkinColors` (`SkinColorSelection`) gains an optional field, `fonts?: { heading?: string; body?: string }`. The values are family names from the list, for example `"Playfair Display"`.
- **Tied to one skin:** like the colours, fonts belong to `selection.skinId`.
- **Reading:** `parseColorSelection` keeps only names that are in the list.
- **Saving:** `admin/skins/colors` rejects a name that isn't in the list with a 400 response and writes nothing.
- **Skins without colour tokens:** these can now save fonts. Colour overrides are still refused, because there are no tokens to override.

**Storefront.**
- **Font file:** `getActiveSkin` adds `brandFontsHref` to `ActiveSkin`, for the active skin's selection only. It's a Google `css2` link for the chosen families (deduplicated), each with `:wght@400;500;600;700;800;900`, plus `&display=swap`.
- **SkinHead:** emits that link after the skin's own fonts link. The preconnects render when either link is present.
- **Overrides:** the overrides stylesheet (`skins/colors`, built by `buildSkinColorCss`) adds `--font-display` for the heading font and `--font-sans` for the body font. Each value is the quoted family name, then a fallback chosen by category:
  - Serif: `ui-serif, Georgia, serif`
  - Monospace: `ui-monospace, monospace`
  - everything else: `ui-sans-serif, system-ui, sans-serif`
- **No colour tokens:** the stylesheet is produced for fonts alone too.
- **Cache-busting:** the hash covers the fonts.

**Preview route.** `GET admin/skins/font-preview?heading=<name>&body=<name>` is admin-only and returns `text/html`.
- **Content:** a sample heading, a paragraph and a button. The heading is in the heading font and the rest in the body font, on a plain light background.
- **Names:** a name not in the list (or empty) is shown in a system font and labelled "Skin's own font". Names are HTML-escaped even though they come from the list.
- **Headers:**
  - `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'self'`
  - `X-Content-Type-Options: nosniff`
  - `Cache-Control: private, max-age=300`
- **Non-admins** get the same refusal as other admin routes.

**Admin (Customize tab).** A "Fonts" section, shown for every skin, including skins without colour tokens.
- **Two fields, "Headings" and "Body text":** each is an `<input list>` backed by a `<datalist>` of the bundled names, labelled with their categories, which gives type-to-search for free.
  - An empty field means "Skin's own font".
  - Typed text that isn't exactly a listed name shows "Pick a font from the list" and blocks saving.
- **The preview frame:** `pluginRoute("admin/skins/font-preview")` with the current picks. It updates about 300 ms after a pick changes, before anything is saved.
- **Saving:** fonts save with the colours through the same button. Its labels become "Save changes" and "Activate with these changes". "Use skin fonts" clears both fields.

## Constraints

- **Where fonts apply:** wherever the skin uses `--font-display` and `--font-sans`. The built-in skins and calm/bold/precision-v2 do. Help text says the skin decides where each font appears.
- **No store policy change:** visitors' browsers already fetch Google Fonts for skins.
- **Shipping:** a core PR on top of #220, tested on staging as the next `0.10.0-preview`. This isn't a skin zip, because the selection, editor, head and routes are core.

## Left to the builder

- The exact layout and copy inside the existing kit components, and the preview's sample text.
- Test coverage:
  - list membership is the only gate on the route, the parser and the preview;
  - the CSS carries only listed names;
  - fonts work on a skin without colour tokens;
  - SkinHead emits the brand fonts link;
  - the preview headers are exact.
