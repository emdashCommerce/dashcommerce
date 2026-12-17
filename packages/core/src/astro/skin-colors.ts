/**
 * Skin colour tokens and schemes (docs/specs/templates-and-skins.md §4.5).
 *
 * Lives in `src/astro` so the storefront helper, the plugin validator and
 * the admin bundle can share one sanitiser. No imports outside this folder.
 *
 * Colour values are hex, rgb() or hsl() only: never `url()`, `var()`,
 * `calc()`, comments or quotes, so a generated `html[data-skin]{…}` block
 * cannot break out of a `<style>` element.
 */

import { type BrandFonts, brandFontsDecls, parseBrandFonts } from "./brand-fonts";
import { SKIN_ID_PATTERN } from "./skin-contract";

export const CSS_TOKEN_PATTERN = /^--[a-z][a-z0-9-]{0,39}$/;
export const SCHEME_ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;
export const MAX_COLOR_TOKENS = 32;
export const MAX_COLOR_SCHEMES = 16;
export const MAX_COLOR_VALUE_LENGTH = 64;

export const SKIN_COLOR_ROLES = [
	"brand",
	"accent",
	"background",
	"surface",
	"text",
	"muted",
	"border",
	"button-text",
] as const;
export type SkinColorRole = (typeof SKIN_COLOR_ROLES)[number];

/**
 * Roles inferred from token names used by v2 `schemes.json` sidecars
 * (those files have `{ token, label, default }` and no `role`).
 */
export const ROLE_BY_TOKEN: Readonly<Record<string, SkinColorRole>> = {
	"--brand": "brand",
	"--pk": "brand",
	"--accent": "accent",
	"--button-bg": "accent",
	"--bg": "background",
	"--surface": "surface",
	"--text": "text",
	"--text-muted": "muted",
	"--border": "border",
	"--border-strong": "border",
	"--button-text": "button-text",
	"--accent-on": "button-text",
};

export function tokenRole(token: SkinColorToken): SkinColorRole | undefined {
	return token.role ?? ROLE_BY_TOKEN[token.token];
}

/** The skin's own look: scheme id `default`, or the first scheme. */
export function defaultScheme(
	schemes: readonly SkinColorSchemeDef[],
): SkinColorSchemeDef | undefined {
	return schemes.find((s) => s.id === "default") ?? schemes[0];
}

export interface SkinColorToken {
	token: string;
	label: string;
	default?: string;
	role?: SkinColorRole;
}

export interface SkinColorSchemeDef {
	id: string;
	name: string;
	values: Record<string, string>;
}

/** Per-store saved selection (`storefrontSkinColors`). */
export interface SkinColorSelection {
	skinId: string;
	schemeId: string;
	overrides: Record<string, string>;
	/** Merchant heading/body Google Fonts; names from the bundled list only. */
	fonts?: BrandFonts;
}

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB =
	/^rgba?\(\s*(?:\d{1,3}%?)\s*(?:[, ]\s*(?:\d{1,3}%?)){2}(?:\s*[,/]\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i;
const HSL =
	/^hsla?\(\s*-?\d+(?:\.\d+)?(?:deg)?\s*(?:[, ]\s*\d{1,3}%){2}(?:\s*[,/]\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i;

const BANNED_IN_COLOR = /[<>"'\\]|url\s*\(|var\s*\(|calc\s*\(|expression\s*\(|\/\*|--/i;

/** True when `value` is a colour the storefront may emit as a CSS custom property. */
export function isSafeCssColor(value: string): boolean {
	return sanitizeCssColor(value) !== null;
}

/**
 * Accept hex / rgb() / hsl() (comma or space separated, optional alpha).
 * Returns a trimmed value, or null when it is not a safe colour.
 */
export function sanitizeCssColor(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const s = value.trim();
	if (s.length < 4 || s.length > MAX_COLOR_VALUE_LENGTH) return null;
	if (BANNED_IN_COLOR.test(s)) return null;
	if (HEX.test(s)) return s.toLowerCase();
	if (RGB.test(s) || HSL.test(s)) {
		// Collapse runs of whitespace so generated CSS hashes stably.
		return s.replace(/\s+/g, " ");
	}
	return null;
}

export function sanitizeCssToken(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const s = value.trim();
	return CSS_TOKEN_PATTERN.test(s) ? s : null;
}

function isRole(v: unknown): v is SkinColorRole {
	return typeof v === "string" && (SKIN_COLOR_ROLES as readonly string[]).includes(v);
}

/** Validate optional `colors` + `schemes` on a skin manifest. Omitted is fine. */
export function validateManifestColorFields(manifest: Record<string, unknown>): string[] {
	const errors: string[] = [];
	const hasColors = manifest.colors !== undefined;
	const hasSchemes = manifest.schemes !== undefined;
	if (!hasColors && !hasSchemes) return errors;

	const tokens = parseColorTokens(manifest.colors, errors);
	const tokenSet = new Set(tokens.map((t) => t.token));

	if (hasSchemes) {
		if (!hasColors) {
			errors.push("manifest: schemes requires colors");
			return errors;
		}
		parseColorSchemes(manifest.schemes, tokenSet, errors);
	}
	return errors;
}

export function parseColorTokens(input: unknown, errors: string[] = []): SkinColorToken[] {
	if (input === undefined) return [];
	if (!Array.isArray(input)) {
		errors.push("manifest: colors must be an array");
		return [];
	}
	if (input.length > MAX_COLOR_TOKENS) {
		errors.push(`manifest: colors has more than ${MAX_COLOR_TOKENS} tokens`);
	}
	const out: SkinColorToken[] = [];
	const seen = new Set<string>();
	for (let i = 0; i < input.length && i < MAX_COLOR_TOKENS; i++) {
		const row = input[i];
		if (row === null || typeof row !== "object" || Array.isArray(row)) {
			errors.push(`manifest: colors[${i}] must be an object`);
			continue;
		}
		const r = row as Record<string, unknown>;
		for (const k of Object.keys(r)) {
			if (k !== "token" && k !== "label" && k !== "default" && k !== "role") {
				errors.push(`manifest: colors[${i}] unknown field "${k}"`);
			}
		}
		const token = sanitizeCssToken(r.token);
		if (!token) {
			errors.push(`manifest: colors[${i}] has a bad token`);
			continue;
		}
		if (seen.has(token)) {
			errors.push(`manifest: colors token "${token}" is duplicated`);
			continue;
		}
		seen.add(token);
		if (typeof r.label !== "string" || r.label.trim().length < 1 || r.label.length > 40) {
			errors.push(`manifest: colors[${i}] label must be 1–40 characters`);
			continue;
		}
		let fallback: string | undefined;
		if (r.default !== undefined) {
			const c = sanitizeCssColor(r.default);
			if (!c) {
				errors.push(`manifest: colors[${i}] default is not a hex, rgb() or hsl() colour`);
				continue;
			}
			fallback = c;
		}
		if (r.role !== undefined && !isRole(r.role)) {
			errors.push(`manifest: colors[${i}] role is not a known colour role`);
			continue;
		}
		out.push({
			token,
			label: r.label.trim(),
			...(fallback ? { default: fallback } : {}),
			...(isRole(r.role) ? { role: r.role } : {}),
		});
	}
	return out;
}

export function parseColorSchemes(
	input: unknown,
	tokenSet: ReadonlySet<string>,
	errors: string[] = [],
): SkinColorSchemeDef[] {
	if (input === undefined) return [];
	if (!Array.isArray(input)) {
		errors.push("manifest: schemes must be an array");
		return [];
	}
	if (input.length > MAX_COLOR_SCHEMES) {
		errors.push(`manifest: schemes has more than ${MAX_COLOR_SCHEMES} entries`);
	}
	if (input.length === 0) {
		errors.push("manifest: schemes must have at least one scheme");
		return [];
	}
	const out: SkinColorSchemeDef[] = [];
	const seen = new Set<string>();
	for (let i = 0; i < input.length && i < MAX_COLOR_SCHEMES; i++) {
		const row = input[i];
		if (row === null || typeof row !== "object" || Array.isArray(row)) {
			errors.push(`manifest: schemes[${i}] must be an object`);
			continue;
		}
		const r = row as Record<string, unknown>;
		for (const k of Object.keys(r)) {
			if (k !== "id" && k !== "name" && k !== "values") {
				errors.push(`manifest: schemes[${i}] unknown field "${k}"`);
			}
		}
		if (typeof r.id !== "string" || !SCHEME_ID_PATTERN.test(r.id)) {
			errors.push(`manifest: schemes[${i}] has a bad id`);
			continue;
		}
		if (seen.has(r.id)) {
			errors.push(`manifest: schemes id "${r.id}" is duplicated`);
			continue;
		}
		seen.add(r.id);
		if (typeof r.name !== "string" || r.name.trim().length < 1 || r.name.length > 40) {
			errors.push(`manifest: schemes[${i}] name must be 1–40 characters`);
			continue;
		}
		if (r.values === null || typeof r.values !== "object" || Array.isArray(r.values)) {
			errors.push(`manifest: schemes[${i}] values must be an object`);
			continue;
		}
		const values: Record<string, string> = {};
		for (const [k, v] of Object.entries(r.values as Record<string, unknown>)) {
			if (!tokenSet.has(k)) {
				errors.push(`manifest: schemes[${i}] value "${k}" is not in colors`);
				continue;
			}
			const c = sanitizeCssColor(v);
			if (!c) {
				errors.push(`manifest: schemes[${i}] "${k}" is not a hex, rgb() or hsl() colour`);
				continue;
			}
			values[k] = c;
		}
		out.push({ id: r.id, name: r.name.trim(), values });
	}
	return out;
}

/** Read `colors` / `schemes` from a validated manifest (or index entry). */
export function colorFieldsFrom(
	input: unknown,
): { colors: SkinColorToken[]; schemes: SkinColorSchemeDef[] } | null {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const errors: string[] = [];
	const colors = parseColorTokens((input as Record<string, unknown>).colors, errors);
	const schemes = parseColorSchemes(
		(input as Record<string, unknown>).schemes,
		new Set(colors.map((t) => t.token)),
		errors,
	);
	if (errors.length) return null;
	if (colors.length === 0) return null;
	return { colors, schemes };
}

export function emptyColorSelection(skinId: string, schemeId = ""): SkinColorSelection {
	return { skinId, schemeId, overrides: {} };
}

/**
 * Coerce a stored setting into a selection. Unknown tokens and unsafe
 * colours are dropped. Returns null when the value is unusable.
 */
export function parseColorSelection(input: unknown): SkinColorSelection | null {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const r = input as Record<string, unknown>;
	if (typeof r.skinId !== "string" || !SKIN_ID_PATTERN.test(r.skinId)) return null;
	const schemeId =
		r.schemeId === undefined || r.schemeId === null
			? ""
			: typeof r.schemeId === "string" && (r.schemeId === "" || SCHEME_ID_PATTERN.test(r.schemeId))
				? r.schemeId
				: null;
	if (schemeId === null) return null;
	const overrides: Record<string, string> = {};
	if (r.overrides !== undefined) {
		if (r.overrides === null || typeof r.overrides !== "object" || Array.isArray(r.overrides)) {
			return null;
		}
		let n = 0;
		for (const [k, v] of Object.entries(r.overrides as Record<string, unknown>)) {
			if (n >= MAX_COLOR_TOKENS) break;
			const token = sanitizeCssToken(k);
			const color = sanitizeCssColor(v);
			if (!token || !color) continue;
			overrides[token] = color;
			n += 1;
		}
	}
	const fonts = parseBrandFonts(r.fonts);
	return { skinId: r.skinId, schemeId, overrides, ...(fonts ? { fonts } : {}) };
}

function defaultSchemeValues(
	colors: SkinColorToken[],
	schemes: SkinColorSchemeDef[],
): Record<string, string> {
	const first = defaultScheme(schemes);
	const out: Record<string, string> = {};
	for (const t of colors) {
		const fromScheme = first?.values[t.token];
		const v = fromScheme ?? t.default;
		if (v) out[t.token] = v;
	}
	return out;
}

/** Scheme + token defaults, then merchant overrides. Only declared tokens. */
export function resolveColorValues(
	colors: SkinColorToken[],
	schemes: SkinColorSchemeDef[],
	selection: SkinColorSelection | null | undefined,
): Record<string, string> {
	const base = defaultSchemeValues(colors, schemes);
	const scheme =
		selection?.schemeId && selection.schemeId !== ""
			? schemes.find((s) => s.id === selection.schemeId)
			: defaultScheme(schemes);
	if (scheme) {
		for (const t of colors) {
			const v = scheme.values[t.token];
			if (v) base[t.token] = v;
		}
	}
	if (selection?.overrides) {
		for (const t of colors) {
			const v = selection.overrides[t.token];
			if (v) {
				const safe = sanitizeCssColor(v);
				if (safe) base[t.token] = safe;
			}
		}
	}
	return base;
}

function sameValues(a: Record<string, string>, b: Record<string, string>): boolean {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const k of keys) {
		if (a[k] !== b[k]) return false;
	}
	return true;
}

/**
 * Scoped override block, or "" when the selection matches the skin's
 * default scheme (so existing stores keep the CSS they already load).
 */
export function buildSkinColorCss(
	skinId: string,
	colors: SkinColorToken[],
	schemes: SkinColorSchemeDef[],
	selection: SkinColorSelection | null | undefined,
): string {
	if (!SKIN_ID_PATTERN.test(skinId)) return "";
	if (selection && selection.skinId !== skinId) return "";
	const resolved = resolveColorValues(colors, schemes, selection);
	const colorDecls = sameValues(resolved, defaultSchemeValues(colors, schemes))
		? []
		: colors
				.map((t) => {
					const v = resolved[t.token];
					return v ? `${t.token}:${v}` : "";
				})
				.filter(Boolean);
	const decls = [...colorDecls, ...brandFontsDecls(selection?.fonts)];
	if (decls.length === 0) return "";
	return `html[data-skin="${skinId}"]{${decls.join(";")}}`;
}

/** Short hash of a colour CSS block, for cache-busting a linked stylesheet. */
export async function skinColorCssHash(css: string): Promise<string> {
	if (!css) return "0";
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(css));
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("")
		.slice(0, 16);
}

export interface ContrastWarning {
	tokenA: string;
	tokenB: string;
	ratio: number;
	/** WCAG 2.2 AA for normal text (4.5:1). */
	aa: boolean;
}

const AA_TEXT = 4.5;

function srgbChannel(c: number): number {
	const x = c / 255;
	return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function luminanceRgb(r: number, g: number, b: number): number {
	return 0.2126 * srgbChannel(r) + 0.7152 * srgbChannel(g) + 0.0722 * srgbChannel(b);
}

function hexToRgb(hex: string): [number, number, number] | null {
	let h = hex.slice(1);
	if (h.length === 3) h = [...h].map((c) => c + c).join("");
	if (h.length === 8) h = h.slice(0, 6);
	if (h.length !== 6) return null;
	const r = Number.parseInt(h.slice(0, 2), 16);
	const g = Number.parseInt(h.slice(2, 4), 16);
	const b = Number.parseInt(h.slice(4, 6), 16);
	if ([r, g, b].some((n) => Number.isNaN(n))) return null;
	return [r, g, b];
}

function parseRgbFn(s: string): [number, number, number] | null {
	const m = s.match(/^rgba?\(\s*([^)]+)\)$/i);
	if (!m) return null;
	const body = (m[1] as string)
		.replace(/\s*\/\s*/g, ",")
		.replace(/\s+/g, " ")
		.trim();
	const parts = body.includes(",")
		? body.split(",").map((p) => p.trim())
		: body.split(" ").filter(Boolean);
	if (parts.length < 3) return null;
	const to8 = (p: string): number | null => {
		if (p.endsWith("%")) {
			const n = Number.parseFloat(p.slice(0, -1));
			if (!Number.isFinite(n)) return null;
			return Math.round(Math.min(100, Math.max(0, n)) * 2.55);
		}
		const n = Number.parseFloat(p);
		if (!Number.isFinite(n)) return null;
		return Math.round(Math.min(255, Math.max(0, n)));
	};
	const r = to8(parts[0] as string);
	const g = to8(parts[1] as string);
	const b = to8(parts[2] as string);
	if (r === null || g === null || b === null) return null;
	return [r, g, b];
}

function hueToRgb(p: number, q: number, t: number): number {
	let x = t;
	if (x < 0) x += 1;
	if (x > 1) x -= 1;
	if (x < 1 / 6) return p + (q - p) * 6 * x;
	if (x < 1 / 2) return q;
	if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
	return p;
}

function parseHslFn(s: string): [number, number, number] | null {
	const m = s.match(/^hsla?\(\s*([^)]+)\)$/i);
	if (!m) return null;
	const body = (m[1] as string)
		.replace(/\s*\/\s*/g, ",")
		.replace(/\s+/g, " ")
		.trim();
	const parts = body.includes(",")
		? body.split(",").map((p) => p.trim())
		: body.split(" ").filter(Boolean);
	if (parts.length < 3) return null;
	const h = Number.parseFloat((parts[0] as string).replace(/deg$/i, ""));
	const sat = Number.parseFloat((parts[1] as string).replace(/%$/, ""));
	const lig = Number.parseFloat((parts[2] as string).replace(/%$/, ""));
	if (![h, sat, lig].every(Number.isFinite)) return null;
	const sl = Math.min(100, Math.max(0, sat)) / 100;
	const l = Math.min(100, Math.max(0, lig)) / 100;
	if (sl === 0) {
		const g = Math.round(l * 255);
		return [g, g, g];
	}
	const q = l < 0.5 ? l * (1 + sl) : l + sl - l * sl;
	const p = 2 * l - q;
	const hk = (((h % 360) + 360) % 360) / 360;
	return [
		Math.round(hueToRgb(p, q, hk + 1 / 3) * 255),
		Math.round(hueToRgb(p, q, hk) * 255),
		Math.round(hueToRgb(p, q, hk - 1 / 3) * 255),
	];
}

/** sRGB triple for a sanitised colour, or null when it cannot be measured. */
export function cssColorToRgb(value: string): [number, number, number] | null {
	const s = sanitizeCssColor(value);
	if (!s) return null;
	if (s.startsWith("#")) return hexToRgb(s);
	if (/^rgba?\(/i.test(s)) return parseRgbFn(s);
	if (/^hsla?\(/i.test(s)) return parseHslFn(s);
	return null;
}

export function contrastRatio(a: string, b: string): number | null {
	const ra = cssColorToRgb(a);
	const rb = cssColorToRgb(b);
	if (!ra || !rb) return null;
	const la = luminanceRgb(...ra);
	const lb = luminanceRgb(...rb);
	const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
	return (hi + 0.05) / (lo + 0.05);
}

const PAIRINGS: Array<[SkinColorRole, SkinColorRole]> = [
	["text", "background"],
	["muted", "background"],
	["text", "surface"],
	["muted", "surface"],
	["button-text", "accent"],
	["button-text", "brand"],
];

/** Warn when a text/background or button pair falls short of WCAG AA. */
export function contrastWarnings(
	colors: SkinColorToken[],
	values: Record<string, string>,
): ContrastWarning[] {
	const byRole = new Map<SkinColorRole, SkinColorToken[]>();
	for (const t of colors) {
		const role = tokenRole(t);
		if (!role) continue;
		const list = byRole.get(role) ?? [];
		list.push(t);
		byRole.set(role, list);
	}
	const out: ContrastWarning[] = [];
	const seen = new Set<string>();
	for (const [roleA, roleB] of PAIRINGS) {
		for (const a of byRole.get(roleA) ?? []) {
			for (const b of byRole.get(roleB) ?? []) {
				const va = values[a.token];
				const vb = values[b.token];
				if (!va || !vb) continue;
				const ratio = contrastRatio(va, vb);
				if (ratio === null) continue;
				const key = `${a.token}|${b.token}`;
				if (seen.has(key)) continue;
				seen.add(key);
				if (ratio + 1e-9 < AA_TEXT) {
					out.push({
						tokenA: a.token,
						tokenB: b.token,
						ratio,
						aa: false,
					});
				}
			}
		}
	}
	return out;
}

/** `#rrggbb` for a native colour input, or null when the value has alpha / is not hex. */
export function toColorInputValue(value: string): string | null {
	const s = sanitizeCssColor(value);
	if (!s) return null;
	if (/^#[0-9a-f]{6}$/.test(s)) return s;
	if (/^#[0-9a-f]{3}$/.test(s)) {
		return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
	}
	const rgb = cssColorToRgb(s);
	if (!rgb) return null;
	if (/^rgba?\(/i.test(s) && /,/.test(s)) {
		const parts = s
			.replace(/^rgba?\(/i, "")
			.replace(/\)$/, "")
			.split(",");
		if (parts.length === 4) {
			const a = Number.parseFloat((parts[3] as string).trim());
			if (Number.isFinite(a) && a < 1) return null;
		}
	}
	return `#${rgb.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}
