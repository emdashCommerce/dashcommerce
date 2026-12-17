# Brand fonts for skins (design)

## Why

Merchants want their brand's fonts on the store. Today a skin's fonts are fixed in its manifest. The only way to change them is to upload a different skin.

## Goal

In Appearance → Customize, the merchant sets a **heading font** and a **body font** for the skin, by Google Fonts family name. Leaving a field empty keeps the skin's own font.

## Non-goals

- Uploaded font files (licensed fonts that aren't on Google). Later, if a merchant asks.
- A third slot for monospace, or italics. The browser synthesises italics.
- A bundled list of all Google families, or search across them.

## Anti-goals

- A wrong or misspelled name must never break the store. Text falls back to the skin's stack and the page still renders.
- Nothing a merchant types reaches the page as raw CSS or HTML.

## Approaches

| | What | Trade-off |
|---|---|---|
| A (chosen, as C step 1) | Any Google family by name | Covers most brand fonts at this size. Medium build. |
| B (later) | Upload `.woff2` files | Covers licensed fonts. Needs file storage, serving and checks. The merchant carries the web licence. |
| C (picked by Tim) | A now, B when needed | |

## How it works

**Saved selection.** `storefrontSkinColors` (`SkinColorSelection`) gains an optional field:

```
fonts?: { heading?: string; body?: string }   // Google css2 family specs, e.g. "Playfair+Display:wght@400;700"
```

It belongs to `selection.skinId` like the colours, so switching skins drops it from the storefront.

- **Server checks (`admin/skins/colors`):** each value must match the existing `FONT_SPEC` grammar in `skin-contract.ts` (anchored, letters, digits, `+`, axis list), at most 120 characters. Anything else gets a 400 response and nothing is written.
- **Reading old settings:** `parseColorSelection` drops any invalid font entry, so selections saved before this change still load.
- **Existence checks:** the server doesn't ask Google whether the family exists. That check is only a convenience, so the admin page does it.

**Storefront.**
- **Font file:** `getActiveSkin` adds `brandFontsHref`, a second Google stylesheet `family=<heading>&family=<body>` (deduplicated). Its query matches `SKIN_FONTS_PATTERN` before it's emitted.
- **SkinHead:** emits that link after the skin's own fonts link. The preconnects are shared.
- **Overrides:** the overrides stylesheet (`skins/colors`, built by `buildSkinColorCss`) also writes:
  - `--font-display: "<Family Name>", <fallback>` when a heading font is set,
  - `--font-sans: "<Family Name>", <fallback>` when a body font is set.
  - The family name comes from the spec (`+` → space). The grammar allows only letters and digits.
  - The fallback is `ui-sans-serif, system-ui, sans-serif`.
- **Cache-busting:** the hash covers the fonts, so the cache link changes when they change.
- **Skins without colour tokens:** the builder must emit the font block for these too. Today it returns "" when a skin has no colour tokens.

**Admin (Customize tab).**
- **Fonts section** under the colours: two text fields, "Headings" and "Body text". Each field's placeholder names the skin's current font, for example "Skin default: Nunito Sans".
- **Checking a name:** as the merchant types, after a short pause, the page loads the family from Google and shows a sample line in it. It also says "Found on Google Fonts" or "Not found on Google Fonts". Google's css2 endpoint sends `Access-Control-Allow-Origin: *`.
- **Which weights get saved:** the page tries `:wght@400;500;600;700;800;900`, then `:wght@400;700`, then no weights. It saves the first one Google accepts. Verified: Lato and Playfair Display accept the first set. A range like `100..900` fails for fonts that don't cover it. An unknown family fails all three.
- **Saving:** a "Not found" family can't be saved (the button is disabled, with that reason). Saving uses the existing Save / "Activate with these colours" buttons. A "Use skin fonts" link clears both fields.

## Constraints

- It applies to every skin that uses `--font-display` and `--font-sans`. The built-in skins and calm/bold/precision-v2 do. In a skin that doesn't use them, the fonts have no effect. The help text says the skin decides where they apply.
- Visitors' browsers already fetch Google Fonts for every skin, so there's no new third party and no CSP change.
- This is a core change, not a skin zip, because the selection, the editor and the head are core. It's tested on staging as the next `0.10.0-preview`.

## Left to the builder

- The exact debounce, copy and layout of the Fonts section within the existing kit components.
- The tests:
  - the spec grammar accepts and rejects the right values;
  - the route stores fonts and refuses bad ones;
  - the CSS contains `--font-display` and `--font-sans` with the family name and no other merchant text;
  - SkinHead emits the second link;
  - a fonts-only selection on a skin without colour tokens still produces CSS.
