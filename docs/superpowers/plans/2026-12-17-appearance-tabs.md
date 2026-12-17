# Tabbed Appearance Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the Appearance page into Skins / Customize / Settings tabs, where any skin can be customized and then activated with its colours in one request.

**Architecture:** One server flag (`activate`) on the existing colours route; the colours editor gains an inactive-skin mode that saves nothing until activation; the page becomes three tabs that share the loaded `admin/skins` data.

**Tech Stack:** TypeScript, React (EmDash admin kit), bun test, biome.

**Spec:** `docs/superpowers/specs/2026-12-17-appearance-tabs-design.md`

## Global Constraints
- Branch `feat/appearance-tabs`, stacked on PR #202 (`cursor/skin-color-schemes-47d5`).
- Admin-only writes, as today; Editors see every tab read-only.
- Never save colours for an inactive skin without activating it.

## Review Focus
1. Activate-with-colours with an invalid colour or unknown scheme: nothing is written, and the active skin is unchanged. (Task 1 test.)
2. An Editor sending `activate: true`: 403, nothing written. (Task 1 test.)
3. Customizing an inactive skin and leaving the tab: the active skin's saved colours are untouched. (Task 2: no request is made before activation.)
4. A skin with no colour tokens: Customize shows the existing "No colour tokens" note, plus an Activate button for an inactive skin.
5. The default look active (no skin): Customize opens on the first skin, marked as not active.

---

### Task 1: `activate` flag on `POST admin/skins/colors`

**Files:** Modify `packages/core/src/routes/skins.ts` (the `admin/skins/colors` handler); Test `packages/core/test/skins-routes.test.ts` ("skin colours").

**Interfaces:** Produces: request body `{ skinId, schemeId, overrides, activate?: boolean }`; response adds `activeSkin: string` when `activate` is true.

- [ ] Test `activate: true saves the colours and switches the skin`: with `settings:storefrontSkin` = `"bold"`, an Admin posts `{ skinId: "calm", schemeId: "linen-sage", overrides: {}, activate: true }` → 200, `settings:storefrontSkin` = `"calm"`, colours stored for `calm`.
- [ ] Test `activate: true writes nothing when a value is rejected`: same start, `schemeId: "nope"` → 400; `storefrontSkin` stays `"bold"`, colours stay unset. Editor with `activate: true` → 403, same assertions.
- [ ] Run `bun test packages/core/test/skins-routes.test.ts` → the new tests fail.
- [ ] Implement: after the existing checks, write the colours, then, when `body.activate === true`, set `settings:storefrontSkin` to `body.skinId` and log it.
- [ ] Run the tests → pass. Commit.

### Task 2: inactive-skin mode in `SkinColorsEditor`

**Files:** Modify `packages/core/src/admin/pages/SkinColorsEditor.tsx`.

**Interfaces:** Consumes Task 1. Produces prop `isActive: boolean`.

- [ ] When `isActive` is false: picking a scheme only changes the draft; the primary button reads "Activate with these colours" and posts the selection with `activate: true` (enabled even when nothing changed); the success toast says the skin is now live. When true: unchanged.
- [ ] With no colour tokens and `isActive` false, the "No colour tokens" note also shows an "Activate" button that posts to `admin/skins/activate`.
- [ ] Typecheck passes. Commit.

### Task 3: tabs in `AppearancePage`

**Files:** Modify `packages/core/src/admin/pages/AppearancePage.tsx`.

**Interfaces:** Consumes Task 2.

- [ ] Tabs `Skins` / `Customize: <skin name>` / `Settings`, in a row like the Storefront text page; state `tab` and `customizing` (skin id; defaults to the active skin, else the first skin).
- [ ] Skins: a top bar with "Upload skin" (opens the existing upload card inline at the top, with its report) and a store link; the active skin's card first. Each card: Customize (sets `customizing`, opens the Customize tab), Activate (inactive skins), Preview, Delete (uploaded skins).
- [ ] Customize: a header naming the skin, whether it's active, and a "Change skin" link back to Skins; then `SkinColorsEditor` with `isActive`.
- [ ] Settings: "Use default look" and the visitor preview toggle.
- [ ] Full repo `bun run test`, `bun run build`, `bun run typecheck`, biome lint on changed files → all pass. Commit.
