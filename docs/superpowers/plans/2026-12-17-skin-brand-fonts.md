# Brand Fonts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merchants pick a heading font and a body font for their skin from a searchable list of Google Fonts, see a preview, and the store uses them.

**Architecture:** Google's family list is bundled as a generated file, and list membership is the only gate. The choice rides on the existing colour selection (`storefrontSkinColors`) and its overrides stylesheet (`skins/colors`). The storefront adds one Google Fonts link. An admin-only plugin route serves a locked-down HTML preview that the Customize tab shows in a frame.

**Tech Stack:** TypeScript, Bun test, Astro (SkinHead), React admin with the kit components.

**Spec:** `docs/superpowers/specs/2026-12-17-skin-brand-fonts-design.md`

**Branch:** `feat/skin-brand-fonts`, based on `feat/appearance-tabs` (PR #220).

## Global Constraints

- Every font name that reaches CSS, HTML or a URL must be in `GOOGLE_FONTS`. Nothing else gates it, and nothing bypasses it.
- The name pattern in the generator is `^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$`, at most 60 characters.
- Every family in the link is requested with the weights `:wght@400;500;600;700;800;900` and the link ends `&display=swap`.
- Fallbacks:
  - Serif: `ui-serif, Georgia, serif`
  - Monospace: `ui-monospace, monospace`
  - everything else: `ui-sans-serif, system-ui, sans-serif`
- The preview's policy header is exactly `default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'self'`.
- Copy:
  - field labels: "Headings", "Body text"
  - empty field: "Skin's own font"
  - unlisted text: "Pick a font from the list"
  - buttons: "Save changes", "Activate with these changes", "Use skin fonts"
- No new allowed host and no new dependency.
- Run tests from `packages/core` with `bun test`. Typecheck with `bun run typecheck` there.

## Review Focus

1. **A colours-only save must keep saved fonts.** Example: a scheme pick, which posts `{skinId, schemeId, overrides}` without `fonts`. Fonts are cleared only by `fonts: null`, `{}`, or clearing the whole selection. (Task 3 test.)
2. **A font Google drops from a later list release.** The stored name is ignored on read, and the store falls back to the skin's font without errors. (Task 2 test.)
3. **Names with digits and spaces.** "Exo 2" must become `Exo+2` in the link and `"Exo 2"` in CSS. (Task 1 test.)
4. **The same font for both slots.** It's requested once in the link. (Task 1 test.)
5. **A token-less skin with fonts only** produces override CSS and a colours stylesheet link, while colour overrides on it are still refused. (Task 2 and Task 3 tests.)

---

### Task 1: Font list and helpers

**Files:**
- Create: `packages/core/scripts/update-google-fonts.ts`
- Create: `packages/core/src/astro/google-fonts.generated.ts` (written by the script)
- Create: `packages/core/src/astro/brand-fonts.ts`
- Test: `packages/core/test/brand-fonts.test.ts`

**Interfaces:**
- Produces:
  - `type GoogleFontCategory = "Sans Serif" | "Serif" | "Display" | "Handwriting" | "Monospace"`
  - `GOOGLE_FONTS: readonly (readonly [string, GoogleFontCategory])[]`, sorted by name
  - in `brand-fonts.ts`:
    - `interface BrandFonts { heading?: string; body?: string }`
    - `isGoogleFont(name: unknown): name is string`
    - `googleFontCategory(name: string): GoogleFontCategory | undefined`
    - `parseBrandFonts(input: unknown): BrandFonts | undefined`: keeps listed names only; `undefined` when none are left
    - `brandFontsHref(fonts: BrandFonts | undefined): string | null`
    - `brandFontsDecls(fonts: BrandFonts | undefined): string[]`: e.g. `['--font-display:"Playfair Display",ui-serif, Georgia, serif']`

- [ ] **Step 1: Write the generator.**
  - Fetch `https://fonts.google.com/metadata/fonts`. Strip any prefix before the first `{`, then parse `familyMetadataList[].{family, category}`.
  - Keep names matching the pattern, sort them, and write the file with the same `HEADER` style as `generate-skins.ts`.
  - Run `bun packages/core/scripts/update-google-fonts.ts`. Expect roughly 1,960 entries, including "Exo 2", "Playfair Display" and "Lato".
- [ ] **Step 2: Write the failing tests in `brand-fonts.test.ts`.**

```ts
it("accepts listed names only", () => {
	expect(isGoogleFont("Playfair Display")).toBe(true);
	expect(isGoogleFont("Exo 2")).toBe(true);
	for (const bad of ["playfair display", "Nope Font Xyz", "Lato;}", "", 7, null]) expect(isGoogleFont(bad)).toBe(false);
});
it("parseBrandFonts drops unlisted names and returns undefined when none remain", () => {
	expect(parseBrandFonts({ heading: "Lato", body: "Gone Font" })).toEqual({ heading: "Lato" });
	expect(parseBrandFonts({ heading: "x" })).toBeUndefined();
	expect(parseBrandFonts("Lato")).toBeUndefined();
});
it("brandFontsHref requests each family once with fixed weights", () => {
	expect(brandFontsHref({ heading: "Exo 2", body: "Exo 2" })).toBe(
		"https://fonts.googleapis.com/css2?family=Exo+2:wght@400;500;600;700;800;900&display=swap");
	expect(brandFontsHref({ heading: "Playfair Display", body: "Lato" })).toBe(
		"https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;500;600;700;800;900&family=Lato:wght@400;500;600;700;800;900&display=swap");
	expect(brandFontsHref(undefined)).toBeNull();
});
it("brandFontsDecls quotes the name and picks the fallback by category", () => {
	expect(brandFontsDecls({ heading: "Playfair Display", body: "Lato" })).toEqual([
		'--font-display:"Playfair Display",ui-serif, Georgia, serif',
		'--font-sans:"Lato",ui-sans-serif, system-ui, sans-serif',
	]);
	expect(brandFontsDecls({ body: "Roboto Mono" })).toEqual(['--font-sans:"Roboto Mono",ui-monospace, monospace']);
});
```

- [ ] **Step 3: Run the tests.** Run `bun test test/brand-fonts.test.ts`. Expected: FAIL, because the module isn't found.
- [ ] **Step 4: Implement `brand-fonts.ts`.** Build a `Map` from `GOOGLE_FONTS` once at module load.
- [ ] **Step 5: Run the tests again.** Expected: PASS.
- [ ] **Step 6: Commit.** Message: "Brand fonts: bundled Google Fonts list and helpers".

### Task 2: Selection and override CSS

**Files:**
- Modify: `packages/core/src/astro/skin-colors.ts` (`SkinColorSelection`, `parseColorSelection`, `buildSkinColorCss`)
- Test: `packages/core/test/skins-colors.test.ts`

**Interfaces:**
- Consumes: `BrandFonts`, `parseBrandFonts` and `brandFontsDecls` from Task 1.
- Produces:
  - `SkinColorSelection.fonts?: BrandFonts`
  - `buildSkinColorCss` keeps its signature. It returns `html[data-skin="<id>"]{<colour decls>;<font decls>}`, or `""` when there are neither.

- [ ] **Step 1: Write failing tests in `describe("resolve and emit")`.**
  - "a fonts-only selection on a skin without colour tokens emits the font block": `buildSkinColorCss("noco", [], [], { skinId: "noco", schemeId: "", overrides: {}, fonts: { heading: "Lato" } })` equals `html[data-skin="noco"]{--font-display:"Lato",ui-sans-serif, system-ui, sans-serif}`.
  - "fonts on the default scheme still emit": colours stay default, but the output contains `--font-sans:` and no colour token.
  - "parseColorSelection keeps listed fonts and drops the rest": `{ skinId: "calm", schemeId: "", overrides: {}, fonts: { heading: "Gone Font", body: "Lato" } }` parses to `fonts: { body: "Lato" }`. A stored value without `fonts` parses with no `fonts` key.
  - "fonts for another skin are ignored": a selection with `skinId: "bold"` gives `""` for `calm`.
- [ ] **Step 2: Run the tests.** Run `bun test test/skins-colors.test.ts`. Expected: the four new tests FAIL.
- [ ] **Step 3: Implement the changes.**
  - `parseColorSelection` adds `fonts` only when `parseBrandFonts` returns a value.
  - `buildSkinColorCss` drops the early `colors.length === 0` return. It collects the colour decls (unchanged rules, still none when the selection equals the default scheme) plus `brandFontsDecls(selection?.fonts)`, and returns `""` when both are empty.
- [ ] **Step 4: Run the whole file.** Run `bun test test/skins-colors.test.ts test/skins-astro.test.ts`. Expected: PASS, with the earlier tests unchanged.
- [ ] **Step 5: Commit.** Message: "Brand fonts: carried on the colour selection and written into the overrides CSS".

### Task 3: Routes

**Files:**
- Modify: `packages/core/src/routes/skins.ts` (`serveSkinColors`, `admin/skins/colors`, new `admin/skins/font-preview`)
- Test: `packages/core/test/skins-routes.test.ts` (new `describe("brand fonts")`)

**Interfaces:**
- Consumes: `isGoogleFont`, `parseBrandFonts` and `BrandFonts` from Task 1, and `buildSkinColorCss` from Task 2.
- Produces:
  - **`POST admin/skins/colors`** accepts `fonts?: { heading?: string | null; body?: string | null } | null`.
  - **`GET admin/skins/font-preview?heading=&body=`** returns `text/html`.

- [ ] **Step 1: Write failing tests**, using the file's existing `call` helper and the `ADMIN`/`EDITOR` users.
  - **"stores listed fonts and serves them in skins/colors":**
    - POST `{ skinId: "calm", schemeId: "", overrides: {}, fonts: { heading: "Playfair Display", body: "Lato" } }` gives 200.
    - The stored selection has those fonts.
    - GET `skins/colors?id=calm` contains `--font-display:"Playfair Display"`.
  - **"refuses an unlisted font and writes nothing":** `fonts: { heading: "Lato;}body{x" }` gives 400 with `error` containing "not a Google font". The KV value is unchanged.
  - **"a save without fonts keeps the saved fonts; fonts: null clears them":**
    - After the first save, a POST with no `fonts` key still stores `fonts.heading === "Playfair Display"`.
    - A POST with `fonts: null` stores no `fonts`.
  - **"a skin without colour tokens can save fonts but not colours":**
    - Use an uploaded skin fixture with no `colors`. Copy the existing upload helper in this file.
    - A fonts-only POST gives 200, and `skins/colors?id=<it>` contains `--font-sans`.
    - `overrides: { "--bg": "#fff" }` gives 400.
  - **"font-preview is admin-only, escapes, and sends the locked-down headers":**
    - An EDITOR gets the same status as other admin routes.
    - An ADMIN with `?heading=Playfair%20Display&body=Nope` gets 200 and `content-type` starting `text/html`.
    - The `content-security-policy` header equals the constant in Global Constraints. `x-content-type-options` is `nosniff`.
    - The body contains `family=Playfair+Display` and "Skin's own font", and not `Nope`.
- [ ] **Step 2: Run the tests.** Run `bun test test/skins-routes.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement the changes.**
  - **`admin/skins/colors`:**
    - Replace the `!palette` 400 with `palette ?? { colors: [], schemes: [] }`. Unknown-token overrides then fail through the existing check.
    - Resolve `fonts` as follows:
      - `undefined`: keep `parseBrandFonts` of the stored selection when its `skinId` matches.
      - `null`, or an object whose values are all empty or null: no fonts.
      - Otherwise each non-empty value must pass `isGoogleFont`, or return 400 `"<value>" is not a Google font in the list.`
    - Store `{ skinId, schemeId, overrides, ...(fonts ? { fonts } : {}) }`.
  - **`serveSkinColors`:** stop returning `/* no colour tokens */` for a token-less skin. Build with an empty palette instead.
  - **`font-preview`:**
    - Admin check first, then a fixed HTML page.
    - The page has a Google `<link>` from `brandFontsHref` when any name is listed, and inline `<style>` with the two font stacks.
    - It shows an `<h1>`, a `<p>` and a `<button>`.
    - Each slot is labelled with the escaped name, or "Skin's own font".
    - Headers come from Global Constraints, plus `Cache-Control: private, max-age=300`.
- [ ] **Step 4: Run the tests again.** Run `bun test test/skins-routes.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: "Brand fonts: save route, token-less skins, admin preview page".

### Task 4: Storefront head

**Files:**
- Modify: `packages/core/src/astro/skins.ts` (`ActiveSkin`, `toActive`)
- Modify: `packages/core/src/astro/components/SkinHead.astro`
- Test: `packages/core/test/skins-astro.test.ts`

**Interfaces:**
- Consumes: `brandFontsHref` (Task 1), and the `selection.fonts` that `parseColorSelection` gives (Task 2).
- Produces: `ActiveSkin.brandFontsHref: string | null`.

- [ ] **Step 1: Write failing tests.**
  - **"links the brand fonts for the active skin only":** the stored selection for `calm` has `fonts.heading "Lato"`. `getActiveSkin` for `calm` has `brandFontsHref` containing `family=Lato:wght@400;500;600;700;800;900`. A previewed `bold` gets `null`.
  - **Extend `describe("SkinHead colours")`:** the source contains `skin.brandFontsHref` in a `<link rel="stylesheet"`, after the `skin.fontsHref` link, and the preconnect block renders when either href is set.
- [ ] **Step 2: Run the tests.** Run `bun test test/skins-astro.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement the changes.**
  - In `toActive`: `brandFontsHref: selection?.skinId === id ? brandFontsHref(selection.fonts) : null`.
  - In `SkinHead`: wrap the preconnects in `(skin.fontsHref || skin.brandFontsHref)`, and emit the brand link after the skin fonts link.
- [ ] **Step 4: Run the tests again.** Run `bun test test/skins-astro.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: "Brand fonts: storefront head links the chosen families".

### Task 5: Customize tab

**Files:**
- Create: `packages/core/src/admin/pages/FontPicker.tsx`
- Modify: `packages/core/src/admin/pages/SkinColorsEditor.tsx`
- Test: `packages/core/test/font-picker.test.tsx` (follow `coupon-box.test.tsx` for rendering)

**Interfaces:**
- Consumes: `GOOGLE_FONTS` and `isGoogleFont` (Task 1), the route body from Task 3, and `pluginRoute` from `../kit`.
  - `pluginRoute` is not exported today. Export it unchanged.
- Produces: `FontPicker({ label, value, onChange, disabled }: { label: string; value: string; onChange: (name: string) => void; disabled: boolean })`.
  - It renders the kit `Input` with `list` pointing at a shared `<datalist id="dc-google-fonts">`. Each option's value is the name and its label is the category.
  - The placeholder is "Skin's own font".
  - It shows "Pick a font from the list" while the text is non-empty and not listed.

- [ ] **Step 1: Write the failing test.** "FontPicker flags text that is not a listed font": rendering with `value "Lato"` shows no message, and `value "Latoo"` shows "Pick a font from the list".
- [ ] **Step 2: Run the test.** Run `bun test test/font-picker.test.tsx`. Expected: FAIL, because the module isn't found.
- [ ] **Step 3: Implement `FontPicker`.**
- [ ] **Step 4: Update `SkinColorsEditor`.**
  - **State:** add `heading` and `body` (from `saved.fonts` when `saved.skinId === skin.id`). Include them in `dirty`.
  - **Saving:** every `persist` body sends `fonts: { heading, body }` with empty values, and that includes the scheme-pick save.
  - **Fonts section:** two pickers, the preview `<iframe>` (src = `pluginRoute("admin/skins/font-preview")` with `heading` and `body` query params, updated 300 ms after the last change, `title="Font preview"`, height about 220px), and a "Use skin fonts" button that clears both fields.
  - **Token-less skins:** the early return also renders the Fonts section, with a "Save changes" / "Activate with these changes" button when fonts change.
  - **Buttons:** relabel them "Save changes" and "Activate with these changes". Disable saving while either picker holds unlisted text.
- [ ] **Step 5: Run the checks.** Run `bun test` (whole suite) and `bun run typecheck`. Expected: all pass, 0 errors.
- [ ] **Step 6: Commit.** Message: "Brand fonts: Customize tab pickers and preview".

### Task 6: Staging

**Files:**
- Modify: `CONTRIBUTING.md`, release section: add "Run `bun packages/core/scripts/update-google-fonts.ts` and commit any change."

- Create: a changeset (`bun run changeset`): `@dashcommerce/core`, minor, "Brand fonts: pick heading and body Google Fonts per skin, with a preview".

- [ ] **Step 1: Publish to staging.** Commit the checklist line and the changeset. Open the PR against `feat/appearance-tabs`. Then follow the staging flow:
  - merge into `preview/staging` and bump to `0.10.0-preview.8`;
  - build, test and pack;
  - vendor the package into the marketplace `staging` branch, update `vendor/README.md`, install, build, push;
  - wait for Railway to report SUCCESS.
- [ ] **Step 2: Check it on staging and take screenshots.**
  - In Customize, pick Playfair Display for headings and Lato for body. The frame preview updates.
  - Save. The home page `<head>` has the brand fonts link, and headings render in Playfair Display.
  - Pick a scheme. The fonts stay.
  - Use skin fonts. The skin's fonts are back.
- [ ] **Step 3: Return core to `main`.** Then `git stash pop` if a stash was made, and run `bun install`.
