/**
 * The storefront's active skin (docs/specs/templates-and-skins.md §4.3).
 *
 * `getActiveSkin(Astro)` reads DashCommerce's settings at request time (the
 * same `getPluginSetting` path `shopperCurrency` uses) and returns what a
 * layout needs to apply a skin: the id for `<html data-skin>`, its colour
 * scheme, and the stylesheet and font links that `SkinHead.astro` renders.
 * Skin CSS is always linked from the plugin's `skins/css` route, never
 * inlined.
 *
 * Preview: `?skin=<id>` applies a skin for the current visitor when they are
 * a signed-in admin, or when the `allowSkinPreview` setting is on (demo
 * stores). The choice is kept in the `dc_skin` cookie; `?skin=default`
 * clears it.
 */

import { type BrandFonts, brandFontsHref, parseBrandFonts } from "./brand-fonts";
import type { ShopSettingReader } from "./currency";
import {
	type SkinColorSchemeDef,
	type SkinColorToken,
	buildSkinColorCss,
	colorFieldsFrom,
	emptyColorSelection,
	parseColorSelection,
	skinColorCssHash,
} from "./skin-colors";
import {
	ALLOW_SKIN_PREVIEW_SETTING,
	DEFAULT_SKIN_VALUE,
	SKIN_ID_PATTERN,
	SKIN_PREVIEW_BODY_PARAM,
	SKIN_PREVIEW_COOKIE,
	SKIN_PREVIEW_HEADING_PARAM,
	SKIN_PREVIEW_PARAM,
	STOREFRONT_SKIN_COLORS_SETTING,
	STOREFRONT_SKIN_OPTIONS_SETTING,
	STOREFRONT_SKIN_SETTING,
	type SkinColorScheme,
	type SkinLinkInfo,
	UPLOADED_SKINS_INDEX_SETTING,
	skinColorsHref,
	skinCssHref,
	skinFontsHref,
} from "./skin-contract";
import {
	type SkinOptionDef,
	type SkinOptionValues,
	buildSkinOptionCss,
	optionFieldsFrom,
	optionHtmlAttrsFrom,
	parseSkinOptionsSetting,
	resolveSkinOptionValues,
} from "./skin-options";
import { BUILTIN_SKINS } from "./skins-builtin.generated";

export {
	SKIN_PREVIEW_COOKIE,
	SKIN_PREVIEW_PARAM,
	type SkinColorScheme,
} from "./skin-contract";

export interface ActiveSkin {
	id: string;
	colorScheme: SkinColorScheme;
	/** The skin's stylesheet (the plugin's `skins/css` route). */
	cssHref: string;
	/** Google Fonts stylesheet for the skin's fonts, or null. */
	fontsHref: string | null;
	/** Google Fonts stylesheet for the merchant's brand fonts on this skin, or null. */
	brandFontsHref: string | null;
	/**
	 * Scoped colour overrides (`html[data-skin="id"]{--token:…}`), or "" when
	 * the store uses the skin's default scheme with no overrides.
	 */
	colorCss: string;
	/** Hash of `colorCss` (`"0"` when empty). Used to cache `colorsHref`. */
	colorCssHash: string;
	/** Linked stylesheet for the same overrides (immutable when `v` matches). */
	colorsHref: string | null;
	/** True when the skin comes from a `?skin=` preview or the `dc_skin` cookie. */
	preview: boolean;
	/** Effective option values: manifest defaults overlaid by saved overrides. */
	options: SkinOptionValues;
	/** HTML `data-*` attributes for those options. */
	optionAttrs: Record<string, string>;
	/**
	 * Scoped option-token CSS (`html[data-skin="id"]{--token:…}`), or "" when
	 * the skin has no token-bound options.
	 */
	optionCss: string;
}

interface CookieJar {
	get(name: string): { value: string } | undefined;
	set?(name: string, value: string, options?: Record<string, unknown>): void;
	delete?(name: string, options?: Record<string, unknown>): void;
}

/** The parts of Astro's global `getActiveSkin` reads. */
export interface SkinRequest {
	url: URL;
	cookies: CookieJar;
	locals?: { user?: { role?: unknown } | null } | Record<string, unknown>;
}

/** EmDash's `Role.ADMIN`. */
const ADMIN_ROLE = 50;

const readPluginSetting: ShopSettingReader = async (key) => {
	try {
		const mod = (await import("emdash")) as {
			getPluginSetting?: (pluginId: string, key: string) => Promise<unknown>;
		};
		return await mod.getPluginSetting?.("dashcommerce", key);
	} catch {
		return undefined;
	}
};

function isAdminVisitor(locals: SkinRequest["locals"]): boolean {
	const user = (locals as { user?: { role?: unknown } | null } | undefined)?.user;
	return typeof user?.role === "number" && user.role >= ADMIN_ROLE;
}

function paletteFrom(source: unknown): {
	colors?: SkinColorToken[];
	schemes?: SkinColorSchemeDef[];
	options?: SkinOptionDef[];
} {
	const parsed = colorFieldsFrom(source);
	const options = optionFieldsFrom(source);
	return {
		...(parsed ? { colors: parsed.colors, schemes: parsed.schemes } : {}),
		...(options.length > 0 ? { options } : {}),
	};
}

function builtinLink(id: string): SkinLinkInfo | null {
	const skin = BUILTIN_SKINS.find((s) => s.manifest.id === id);
	if (!skin) return null;
	return {
		colorScheme: skin.manifest.colorScheme,
		hash: skin.hash,
		...(skin.manifest.fonts ? { fonts: skin.manifest.fonts } : {}),
		...paletteFrom(skin.manifest),
	};
}

function uploadedLink(index: unknown, id: string): SkinLinkInfo | null {
	if (!index || typeof index !== "object") return null;
	const entry = (index as Record<string, unknown>)[id];
	if (!entry || typeof entry !== "object") return null;
	const { colorScheme, hash, fonts } = entry as Record<string, unknown>;
	if (colorScheme !== "light" && colorScheme !== "dark") return null;
	if (typeof hash !== "string" || !/^[0-9a-f]{8,64}$/.test(hash)) return null;
	return {
		colorScheme,
		hash,
		...(typeof fonts === "string" ? { fonts } : {}),
		...paletteFrom(entry),
	};
}

const COOKIE_OPTIONS = {
	path: "/",
	httpOnly: true,
	sameSite: "lax",
	maxAge: 60 * 60 * 24,
} as const;

function setPreviewCookie(cookies: CookieJar, id: string): void {
	try {
		cookies.set?.(SKIN_PREVIEW_COOKIE, id, { ...COOKIE_OPTIONS });
	} catch {
		// Headers already sent: the preview still applies to this page.
	}
}

function clearPreviewCookie(cookies: CookieJar): void {
	try {
		if (cookies.get(SKIN_PREVIEW_COOKIE)) cookies.delete?.(SKIN_PREVIEW_COOKIE, { path: "/" });
	} catch {
		// Headers already sent.
	}
}

/**
 * True when the URL carries a `?skin=` preview parameter. Layouts add
 * `noindex` to such pages and keep the parameter out of the canonical URL.
 */
export function hasSkinPreviewParam(url: URL): boolean {
	return url.searchParams.has(SKIN_PREVIEW_PARAM);
}

/** `url` without the `?skin=` preview parameter, for canonical and og:url. */
export function withoutSkinParam(url: string | URL): string {
	let parsed: URL;
	try {
		parsed = new URL(url.toString());
	} catch {
		return url.toString();
	}
	if (!parsed.searchParams.has(SKIN_PREVIEW_PARAM)) return parsed.toString();
	parsed.searchParams.delete(SKIN_PREVIEW_PARAM);
	return parsed.toString();
}

/**
 * The skin to apply to this request, or null for the template's own look.
 * Pass Astro's global (`getActiveSkin(Astro)`); `readSetting` is for tests.
 */
export async function getActiveSkin(
	astro: SkinRequest,
	readSetting: ShopSettingReader = readPluginSetting,
): Promise<ActiveSkin | null> {
	const param = astro.url.searchParams.get(SKIN_PREVIEW_PARAM);
	const cookie = astro.cookies.get(SKIN_PREVIEW_COOKIE)?.value;
	const requested = param ?? cookie ?? null;

	let index: unknown;
	let indexLoaded = false;
	const resolve = async (id: string): Promise<SkinLinkInfo | null> => {
		if (!SKIN_ID_PATTERN.test(id)) return null;
		const builtin = builtinLink(id);
		if (builtin) return builtin;
		if (!indexLoaded) {
			index = await readSetting(UPLOADED_SKINS_INDEX_SETTING);
			indexLoaded = true;
		}
		return uploadedLink(index, id);
	};
	const toActive = async (
		id: string,
		link: SkinLinkInfo,
		preview: boolean,
		selectionRaw: unknown,
		optionsRaw: unknown,
		previewFonts?: BrandFonts,
	): Promise<ActiveSkin> => {
		const stored = parseColorSelection(selectionRaw);
		// A font preview swaps in the previewed fonts for this render only.
		const selection = previewFonts
			? { ...(stored?.skinId === id ? stored : emptyColorSelection(id)), fonts: previewFonts }
			: stored;
		const colorCss = buildSkinColorCss(id, link.colors ?? [], link.schemes ?? [], selection);
		const colorCssHash = await skinColorCssHash(colorCss);
		const defs = link.options ?? [];
		const savedOptions = parseSkinOptionsSetting(optionsRaw)[id];
		const options = resolveSkinOptionValues(defs, savedOptions);
		const optionAttrs = optionHtmlAttrsFrom(defs, options);
		const optionCss = buildSkinOptionCss(id, defs, options);
		return {
			id,
			colorScheme: link.colorScheme,
			cssHref: skinCssHref(id, link.hash),
			fontsHref: skinFontsHref(link.fonts),
			brandFontsHref: selection?.skinId === id ? brandFontsHref(selection.fonts) : null,
			colorCss,
			colorCssHash,
			colorsHref: colorCss ? skinColorsHref(id, colorCssHash, previewFonts) : null,
			preview,
			options,
			optionAttrs,
			optionCss,
		};
	};

	if (param === DEFAULT_SKIN_VALUE) clearPreviewCookie(astro.cookies);

	if (requested !== null) {
		const mayPreview =
			isAdminVisitor(astro.locals) || (await readSetting(ALLOW_SKIN_PREVIEW_SETTING)) === true;
		if (mayPreview) {
			if (requested === DEFAULT_SKIN_VALUE) return null;
			const link = await resolve(requested);
			if (link) {
				const q = astro.url.searchParams;
				const fontPreview =
					param !== null && (q.has(SKIN_PREVIEW_HEADING_PARAM) || q.has(SKIN_PREVIEW_BODY_PARAM));
				// The preview frame must not change which skin the admin browses with.
				if (!fontPreview && param !== null && param !== cookie) {
					setPreviewCookie(astro.cookies, requested);
				}
				const selection = await readSetting(STOREFRONT_SKIN_COLORS_SETTING);
				const optionOverrides = await readSetting(STOREFRONT_SKIN_OPTIONS_SETTING);
				const previewFonts = fontPreview
					? (parseBrandFonts({
							heading: q.get(SKIN_PREVIEW_HEADING_PARAM),
							body: q.get(SKIN_PREVIEW_BODY_PARAM),
						}) ?? {})
					: undefined;
				return toActive(requested, link, true, selection, optionOverrides, previewFonts);
			}
			// Unknown id: drop a stale cookie and fall back to the store's skin.
			if (param === null) clearPreviewCookie(astro.cookies);
		}
	}

	const stored = await readSetting(STOREFRONT_SKIN_SETTING);
	if (typeof stored !== "string" || stored === "" || stored === DEFAULT_SKIN_VALUE) return null;
	const link = await resolve(stored);
	if (!link) return null;
	const selection = await readSetting(STOREFRONT_SKIN_COLORS_SETTING);
	const optionOverrides = await readSetting(STOREFRONT_SKIN_OPTIONS_SETTING);
	return toActive(stored, link, false, selection, optionOverrides);
}

/**
 * Alias of `getActiveSkin`. Layouts that already call this (or `getActiveSkin`)
 * pick up skin `options` without a template update.
 */
export const resolveStorefrontSkin = getActiveSkin;
