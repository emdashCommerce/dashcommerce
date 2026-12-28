/**
 * Skin contract shared by the storefront helpers (`getActiveSkin`,
 * `SkinHead.astro`) and the plugin's skin validator and routes
 * (docs/specs/templates-and-skins.md §4).
 *
 * Shipped as source with the rest of `src/astro`, so it must not import
 * anything outside this folder.
 */

import type { SkinColorSchemeDef, SkinColorToken } from "./skin-colors";
import type { SkinOptionDef } from "./skin-options";

/** Skin ids: `^[a-z][a-z0-9-]{1,39}$`. */
export const SKIN_ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;

// Anchored Google Fonts css2 family= query: 1–3 families, no extra parameters.
const FONT_NAME = "[A-Za-z][A-Za-z0-9]*(?:\\+[A-Za-z][A-Za-z0-9]*)*";
const FONT_AXES = "[a-z]{3,5}(?:,[a-z]{3,5})*";
const FONT_NUM = "\\d+(?:\\.\\d+)?(?:\\.\\.\\d+(?:\\.\\d+)?)?";
const FONT_TUPLE = `${FONT_NUM}(?:,${FONT_NUM})*`;
const FONT_VALUES = `${FONT_TUPLE}(?:;${FONT_TUPLE})*`;
const FONT_SPEC = `${FONT_NAME}(?::${FONT_AXES}@${FONT_VALUES})?`;
export const SKIN_FONTS_PATTERN_SOURCE = `^family=${FONT_SPEC}(?:&family=${FONT_SPEC}){0,2}$`;
export const SKIN_FONTS_PATTERN = new RegExp(SKIN_FONTS_PATTERN_SOURCE);

/** `?skin=<id>` previews a skin (§4.3); `?skin=default` clears the preview. */
export const SKIN_PREVIEW_PARAM = "skin";
/** Cookie that keeps a preview skin across pages. */
export const SKIN_PREVIEW_COOKIE = "dc_skin";
/** Value of `?skin=` that clears a preview and shows the template's own look. */
export const DEFAULT_SKIN_VALUE = "default";

/** Public plugin route that serves a skin's CSS (`?id=<id>&v=<hash>`). */
export const SKIN_CSS_ROUTE = "/_emdash/api/plugins/dashcommerce/skins/css";
/**
 * Public plugin route that serves the store's colour overrides for a skin
 * (`?id=<id>&v=<hash>`). Tiny, immutable when `v` matches.
 */
export const SKIN_COLORS_ROUTE = "/_emdash/api/plugins/dashcommerce/skins/colors";

/** Setting that names the active skin (`""` = the template's default look). */
export const STOREFRONT_SKIN_SETTING = "storefrontSkin";
/** Setting that lets any visitor preview skins with `?skin=` (demo stores). */
export const ALLOW_SKIN_PREVIEW_SETTING = "allowSkinPreview";
/**
 * Per-store colour selection: `{ skinId, schemeId, overrides }`. Applied
 * only while that skin is active. Not writable through the generic
 * settings route (use `POST admin/skins/colors`).
 */
export const STOREFRONT_SKIN_COLORS_SETTING = "storefrontSkinColors";
/**
 * Per-skin option overrides: `{ [skinId]: { [optionId]: string | boolean } }`.
 * Applied only while that skin is active or previewed. Not writable through
 * the generic settings route (use `POST admin/skins/options`).
 */
export const STOREFRONT_SKIN_OPTIONS_SETTING = "storefrontSkinOptions";
/**
 * Internal setting the plugin keeps in sync with its `skins` storage
 * collection: what the storefront needs to link an uploaded skin, keyed by
 * id. Not writable through the settings route.
 */
export const UPLOADED_SKINS_INDEX_SETTING = "uploadedSkinsIndex";

export type SkinColorScheme = "light" | "dark";

/** What the storefront needs to link one skin. */
export interface SkinLinkInfo {
	colorScheme: SkinColorScheme;
	/** Hash of the served CSS, used to bust caches. */
	hash: string;
	fonts?: string;
	/** Optional colour tokens the merchant may override. */
	colors?: SkinColorToken[];
	/** Optional prebuilt schemes; id `default` (or the first) is the skin's own look. */
	schemes?: SkinColorSchemeDef[];
	/** Optional customisation options declared on the skin manifest. */
	options?: SkinOptionDef[];
}

export function skinCssHref(id: string, hash: string): string {
	return `${SKIN_CSS_ROUTE}?id=${encodeURIComponent(id)}&v=${encodeURIComponent(hash)}`;
}

/** Admin font-preview params on `?skin=` (the Customize tab's preview frame). */
export const SKIN_PREVIEW_HEADING_PARAM = "skin_heading";
export const SKIN_PREVIEW_BODY_PARAM = "skin_body";

/**
 * Colour/font override stylesheet. `previewFonts` (already list-checked)
 * rides on the URL so a previewed font reaches the served CSS.
 */
export function skinColorsHref(
	id: string,
	hash: string,
	previewFonts?: { heading?: string; body?: string },
): string {
	const base = `${SKIN_COLORS_ROUTE}?id=${encodeURIComponent(id)}&v=${encodeURIComponent(hash)}`;
	if (!previewFonts) return base;
	return `${base}&heading=${encodeURIComponent(previewFonts.heading ?? "")}&body=${encodeURIComponent(previewFonts.body ?? "")}`;
}

/** Google Fonts stylesheet for a manifest `fonts` query, or null when it is absent or invalid. */
export function skinFontsHref(fonts: unknown): string | null {
	if (typeof fonts !== "string" || !SKIN_FONTS_PATTERN.test(fonts)) return null;
	return `https://fonts.googleapis.com/css2?${fonts}&display=swap`;
}
