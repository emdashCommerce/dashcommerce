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

import {
	ALLOW_SKIN_PREVIEW_SETTING,
	DEFAULT_SKIN_VALUE,
	SKIN_ID_PATTERN,
	SKIN_PREVIEW_COOKIE,
	SKIN_PREVIEW_PARAM,
	type SkinColorScheme,
	type SkinLinkInfo,
	STOREFRONT_SKIN_SETTING,
	UPLOADED_SKINS_INDEX_SETTING,
	skinCssHref,
	skinFontsHref,
} from "./skin-contract";
import { BUILTIN_SKINS } from "./skins-builtin.generated";
import type { ShopSettingReader } from "./currency";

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
	/** True when the skin comes from a `?skin=` preview or the `dc_skin` cookie. */
	preview: boolean;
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

function builtinLink(id: string): SkinLinkInfo | null {
	const skin = BUILTIN_SKINS.find((s) => s.manifest.id === id);
	if (!skin) return null;
	return {
		colorScheme: skin.manifest.colorScheme,
		hash: skin.hash,
		...(skin.manifest.fonts ? { fonts: skin.manifest.fonts } : {}),
	};
}

function uploadedLink(index: unknown, id: string): SkinLinkInfo | null {
	if (!index || typeof index !== "object") return null;
	const entry = (index as Record<string, unknown>)[id];
	if (!entry || typeof entry !== "object") return null;
	const { colorScheme, hash, fonts } = entry as Record<string, unknown>;
	if (colorScheme !== "light" && colorScheme !== "dark") return null;
	if (typeof hash !== "string" || !/^[0-9a-f]{8,64}$/.test(hash)) return null;
	return { colorScheme, hash, ...(typeof fonts === "string" ? { fonts } : {}) };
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
	const toActive = (id: string, link: SkinLinkInfo, preview: boolean): ActiveSkin => ({
		id,
		colorScheme: link.colorScheme,
		cssHref: skinCssHref(id, link.hash),
		fontsHref: skinFontsHref(link.fonts),
		preview,
	});

	if (param === DEFAULT_SKIN_VALUE) clearPreviewCookie(astro.cookies);

	if (requested !== null) {
		const mayPreview =
			isAdminVisitor(astro.locals) || (await readSetting(ALLOW_SKIN_PREVIEW_SETTING)) === true;
		if (mayPreview) {
			if (requested === DEFAULT_SKIN_VALUE) return null;
			const link = await resolve(requested);
			if (link) {
				if (param !== null && param !== cookie) setPreviewCookie(astro.cookies, requested);
				return toActive(requested, link, true);
			}
			// Unknown id: drop a stale cookie and fall back to the store's skin.
			if (param === null) clearPreviewCookie(astro.cookies);
		}
	}

	const stored = await readSetting(STOREFRONT_SKIN_SETTING);
	if (typeof stored !== "string" || stored === "" || stored === DEFAULT_SKIN_VALUE) return null;
	const link = await resolve(stored);
	return link ? toActive(stored, link, false) : null;
}
