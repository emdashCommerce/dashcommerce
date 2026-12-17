# Appearance page: skins, then customize, then settings

## Why
The Appearance page is one long scroll. The colour editor (PR #202) sits above the skin list and takes over the page, and "Upload a skin" is at the bottom. Merchants should pick a skin first and then move on to that skin's colours, the way WordPress separates Themes from the Customizer.

## Goals
- Three tabs: **Skins**, **Customize**, **Settings**.
- **Skins:** the active skin first, then the others. "Upload skin" sits at the top of the tab. Each skin has Customize, Preview and (for uploaded skins) Delete; skins that aren't active also have Activate.
- **Customize:** works on any skin, not only the active one. It shows that skin's colour schemes, then brand colours, with the live sample. A "Change skin" link goes back to Skins.
  - Active skin: behaves as today (picking a scheme saves; "Save colours").
  - Inactive skin: nothing is saved until "Activate with these colours", which saves the colours and switches the store's skin in one request.
- **Settings:** "Use default look" and visitor skin previews.

## Non-goals
- A live storefront preview with unsaved colours (option C).
- Per-skin settings other than colours. Skins declare none today. The Customize tab is the place they would go later.

## Anti-goals
- Saving colours for an inactive skin without activating it. The store keeps one colour choice, so this would wipe the active skin's colours.
- Shoppers seeing a skin without its chosen colours, or the other way round.

## Approaches
- A. Customize the active skin only. No server change, but you must switch the store's skin to try its colours.
- **B. Customize any skin and activate it with its colours (picked).** One small server change.
- C. B plus a live storefront preview of unsaved colours. The storefront would have to render unsaved colours; much more work.

## Server
`POST admin/skins/colors` takes `activate: true`. After every existing check passes, it saves the colours and then sets the store's skin. If a check fails, nothing is written. Admin-only, as today.

## Left to the builder
Layout details, copy, and the tab after an action (activate from Skins → stay; activate from Customize → stay on Customize, now as the active skin).
