/**
 * Skin contract shared by the storefront helpers (`getActiveSkin`,
 * `SkinHead.astro`) and the plugin's skin validator and routes
 * (docs/specs/templates-and-skins.md §4).
 *
 * Shipped as source with the rest of `src/astro`, so it must not import
 * anything outside this folder.
 */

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

/** Setting that names the active skin (`""` = the template's default look). */
export const STOREFRONT_SKIN_SETTING = "storefrontSkin";
/** Setting that lets any visitor preview skins with `?skin=` (demo stores). */
export const ALLOW_SKIN_PREVIEW_SETTING = "allowSkinPreview";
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
}

export function skinCssHref(id: string, hash: string): string {
	return `${SKIN_CSS_ROUTE}?id=${encodeURIComponent(id)}&v=${encodeURIComponent(hash)}`;
}

/** Google Fonts stylesheet for a manifest `fonts` query, or null when it is absent or invalid. */
export function skinFontsHref(fonts: unknown): string | null {
	if (typeof fonts !== "string" || !SKIN_FONTS_PATTERN.test(fonts)) return null;
	return `https://fonts.googleapis.com/css2?${fonts}&display=swap`;
}
