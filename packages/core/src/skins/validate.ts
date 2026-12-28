/**
 * Skin validation (docs/specs/templates-and-skins.md §4.2).
 *
 * Pure functions over strings: the same rules as the draft checker
 * `docs/specs/tools/check-skin.mjs` (ported, behaviour kept identical), plus
 * the upload rules from §4.2/§4.4: the CSS is parsed and re-serialised with
 * postcss and only the re-serialised text is stored and served.
 *
 * Runs on Cloudflare Workers and Node: no Node built-ins, hashing through
 * Web Crypto.
 */

import postcss from "postcss";
import {
	type SkinColorSchemeDef,
	type SkinColorToken,
	validateManifestColorFields,
} from "../astro/skin-colors";
import {
	SKIN_FONTS_PATTERN,
	SKIN_FONTS_PATTERN_SOURCE,
	SKIN_ID_PATTERN,
} from "../astro/skin-contract";
import { type SkinOptionDef, validateManifestOptionFields } from "../astro/skin-options";
import { CORE_CLASSES } from "./core-classes.generated";

export const REQUIRED_TOKENS = [
	"--bg",
	"--bg-2",
	"--bg-3",
	"--surface",
	"--surface-2",
	"--text",
	"--text-mid",
	"--text-muted",
	"--accent",
	"--accent-on",
	"--gold",
	"--gold-light",
	"--gold-dim",
	"--ember",
	"--ember-bg",
	"--success",
	"--success-bg",
	"--border",
	"--border-mid",
	"--border-strong",
	"--font-sans",
	"--font-display",
	"--font-mono",
	"--radius",
	"--radius-lg",
	"--wide",
	"--narrow",
] as const;
export const MAX_BYTES = 40 * 1024;
export const MAX_DATA_URI = 8 * 1024;
/** Largest manifest an upload may carry. */
export const MAX_MANIFEST_BYTES = 16 * 1024;

const MANIFEST_KEYS = new Set([
	"$schema",
	"id",
	"name",
	"version",
	"core",
	"tokenContract",
	"description",
	"author",
	"license",
	"homepage",
	"colorScheme",
	"fonts",
	"swatch",
	"css",
	"preview",
	"colors",
	"schemes",
	"options",
]);

export const FONTS_PATTERN_SOURCE = SKIN_FONTS_PATTERN_SOURCE;
export const FONTS_PATTERN = SKIN_FONTS_PATTERN;
export const CSS_FILE_PATTERN = /^[A-Za-z0-9._-]+\.css$/;
export const ID_PATTERN = SKIN_ID_PATTERN;
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
export const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;

const BANNED_AT = new Set(["import", "font-face", "namespace", "charset"]);
const BANNED_FUNCS = new Set(["url", "image-set", "-webkit-image-set"]);

export function cssUnescape(s: string): string {
	return s
		.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?/g, (_, hex: string) => {
			const code = Number.parseInt(hex, 16);
			if (code === 0) return "�";
			try {
				return String.fromCodePoint(code);
			} catch {
				return "�";
			}
		})
		.replace(/\\(.)/g, "$1");
}

function isIdentChar(ch: string | undefined): boolean {
	return ch !== undefined && /[A-Za-z0-9_\-]/.test(ch);
}

/** Scan a quoted string starting at `i`. Returns the index after the closer, or -1 if unterminated. */
function scanString(css: string, i: number): number {
	const quote = css[i];
	let j = i + 1;
	while (j < css.length) {
		if (css[j] === "\\") {
			j += 1;
			if (j < css.length) j += 1;
			continue;
		}
		if (css[j] === quote) return j + 1;
		j += 1;
	}
	return -1;
}

function skipComment(css: string, i: number): { i: number; error?: string } {
	if (css[i] === "/" && css[i + 1] === "*") {
		const end = css.indexOf("*/", i + 2);
		if (end === -1) return { i: css.length, error: "unterminated comment" };
		return { i: end + 2 };
	}
	return { i };
}

function skipWsAndComments(css: string, start: number, errors: string[]): number {
	let i = start;
	for (;;) {
		while (i < css.length && /\s/.test(css[i] as string)) i += 1;
		if (css[i] === "/" && css[i + 1] === "*") {
			const c = skipComment(css, i);
			if (c.error) {
				errors.push(c.error);
				return css.length;
			}
			i = c.i;
			continue;
		}
		return i;
	}
}

function readIdent(css: string, start: number): { ident: string; i: number } {
	if (!(isIdentChar(css[start]) || css[start] === "\\")) return { ident: "", i: start };
	let i = start;
	while (i < css.length) {
		if (css[i] === "\\") {
			i += 1;
			if (i >= css.length) break;
			if (/[0-9a-fA-F]/.test(css[i] as string)) {
				let n = 0;
				while (n < 6 && i < css.length && /[0-9a-fA-F]/.test(css[i] as string)) {
					i += 1;
					n += 1;
				}
				if (i < css.length && /[ \t\r\n\f]/.test(css[i] as string)) i += 1;
			} else {
				i += 1;
			}
			continue;
		}
		if (isIdentChar(css[i])) {
			i += 1;
			continue;
		}
		break;
	}
	return { ident: css.slice(start, i), i };
}

function skipSimpleSelectorPart(sel: string, start: number): number {
	let i = start;
	const c = sel[i];
	if (c === "[") {
		i += 1;
		while (i < sel.length && sel[i] !== "]") {
			if (sel[i] === '"' || sel[i] === "'") {
				const end = scanString(sel, i);
				i = end === -1 ? sel.length : end;
			} else {
				if (sel[i] === "\\") i += 1;
				i += 1;
			}
		}
		return sel[i] === "]" ? i + 1 : i;
	}
	if (c === ":") {
		i += 1;
		if (sel[i] === ":") i += 1;
		while (i < sel.length && /[A-Za-z0-9_-]/.test(sel[i] as string)) i += 1;
		if (sel[i] === "(") {
			let depth = 1;
			i += 1;
			while (i < sel.length && depth) {
				if (sel[i] === '"' || sel[i] === "'") {
					const end = scanString(sel, i);
					if (end === -1) return sel.length;
					i = end;
					continue;
				}
				if (sel[i] === "(") depth += 1;
				else if (sel[i] === ")") depth -= 1;
				i += 1;
			}
		}
		return i;
	}
	if (c === "." || c === "#") {
		i += 1;
		while (i < sel.length && /[A-Za-z0-9_-]/.test(sel[i] as string)) i += 1;
		return i;
	}
	return i + 1;
}

/** True when the first combinator after the skin root is a sibling combinator. */
export function siblingEscapesRoot(selector: string, scope: string): boolean {
	if (!selector.startsWith(scope)) return false;
	let i = scope.length;
	while (i < selector.length) {
		const c = selector[i];
		if (c === "." || c === "#" || c === ":" || c === "[") {
			i = skipSimpleSelectorPart(selector, i);
			continue;
		}
		break;
	}
	while (i < selector.length && /\s/.test(selector[i] as string)) i += 1;
	return selector[i] === "+" || selector[i] === "~";
}

export function splitSelectors(sel: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let cur = "";
	for (let i = 0; i < sel.length; i++) {
		const c = sel[i] as string;
		if (c === '"' || c === "'") {
			const end = scanString(sel, i);
			if (end === -1) {
				cur += sel.slice(i);
				break;
			}
			cur += sel.slice(i, end);
			i = end - 1;
			continue;
		}
		if (c === "(") depth += 1;
		if (c === ")") depth -= 1;
		if (c === "," && !depth) {
			if (cur.trim()) out.push(cur.trim());
			cur = "";
		} else cur += c;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}

function splitDecls(body: string, errors: string[]): string[] {
	const decls: string[] = [];
	let cur = "";
	let i = 0;
	while (i < body.length) {
		if (body[i] === "/" && body[i + 1] === "*") {
			const c = skipComment(body, i);
			if (c.error) {
				errors.push(c.error);
				break;
			}
			i = c.i;
			continue;
		}
		if (body[i] === '"' || body[i] === "'") {
			const end = scanString(body, i);
			if (end === -1) {
				errors.push("unterminated string");
				cur += body.slice(i);
				break;
			}
			cur += body.slice(i, end);
			i = end;
			continue;
		}
		if (body[i] === ";") {
			const t = cur.trim();
			if (t) decls.push(t);
			cur = "";
			i += 1;
			continue;
		}
		cur += body[i];
		i += 1;
	}
	const t = cur.trim();
	if (t) decls.push(t);
	return decls;
}

function isZeroLength(val: string): boolean {
	return /^0+(\.0+)?(?:px|em|rem|%|vh|vw|dvh|svh|pt|ex|ch)?$/i.test(val);
}

export function isHidingDecl(d: string): boolean {
	const cleaned = d.replace(/\s*!important\s*$/i, "").trim();
	const colon = cleaned.indexOf(":");
	if (colon === -1) return false;
	const prop = cleaned.slice(0, colon).trim().toLowerCase();
	const val = cleaned
		.slice(colon + 1)
		.trim()
		.toLowerCase();
	if (prop === "display" && val === "none") return true;
	if (prop === "visibility" && val === "hidden") return true;
	if (prop === "content") return true;
	if (prop === "order") return true;
	if (prop === "opacity" && Number.parseFloat(val) === 0) return true;
	if (prop === "height" && isZeroLength(val)) return true;
	if (prop === "pointer-events" && val === "none") return true;
	return false;
}

function atRuleName(head: string): string {
	const m = head.match(/^@([^\s{(]+)/);
	if (!m) return "";
	return cssUnescape(m[1] as string).toLowerCase();
}

export interface WalkedRule {
	selector: string;
	decls: string[];
	at: string;
}

/**
 * Minimal CSS walker: yields { selector, decls, at } for every style rule, and at-rules seen.
 * Comments inside strings are not treated as comments. Unterminated strings error instead of looping.
 */
export function walk(input: string): { rules: WalkedRule[]; atRules: string[]; errors: string[] } {
	const css = input;
	const rules: WalkedRule[] = [];
	const atRules: string[] = [];
	const errors: string[] = [];
	let i = 0;
	const stack: Array<{ at: string }> = [];
	let buf = "";

	while (i < css.length) {
		if (css[i] === "/" && css[i + 1] === "*") {
			const c = skipComment(css, i);
			if (c.error) {
				errors.push(c.error);
				break;
			}
			i = c.i;
			continue;
		}
		const ch = css[i] as string;
		if (ch === '"' || ch === "'") {
			const end = scanString(css, i);
			if (end === -1) {
				errors.push("unterminated string");
				break;
			}
			buf += css.slice(i, end);
			i = end;
			continue;
		}
		if (ch === "{") {
			const head = buf.trim();
			buf = "";
			if (head.startsWith("@")) {
				atRules.push(head);
				stack.push({ at: head });
			} else {
				let depth = 1;
				let j = i + 1;
				let nested = false;
				while (j < css.length && depth) {
					if (css[j] === "/" && css[j + 1] === "*") {
						const c = skipComment(css, j);
						if (c.error) {
							errors.push(c.error);
							j = css.length;
							break;
						}
						j = c.i;
						continue;
					}
					if (css[j] === '"' || css[j] === "'") {
						const end = scanString(css, j);
						if (end === -1) {
							errors.push("unterminated string");
							j = css.length;
							depth = 0;
							break;
						}
						j = end;
						continue;
					}
					if (css[j] === "{") {
						depth += 1;
						if (depth > 1) nested = true;
					} else if (css[j] === "}") {
						depth -= 1;
					}
					j += 1;
				}
				if (nested) {
					errors.push(`native CSS nesting is not allowed: ${head.slice(0, 80)}`);
				}
				const body = css.slice(i + 1, j - 1 >= i ? j - 1 : i + 1);
				const at = stack.map((s) => s.at).join(" ");
				if (!stack.some((s) => /^@(-webkit-)?keyframes/i.test(s.at))) {
					rules.push({
						selector: head,
						decls: splitDecls(body, errors),
						at,
					});
				}
				i = j;
				continue;
			}
		} else if (ch === "}") {
			stack.pop();
			buf = "";
		} else if (ch === ";" && !stack.length && buf.trim().startsWith("@")) {
			atRules.push(buf.trim());
			buf = "";
		} else buf += ch;
		i += 1;
	}
	return { rules, atRules, errors };
}

function scanParenArgs(
	css: string,
	i: number,
	errors: string[],
): { end: number; chunks: string[] } {
	// i points at '('
	let depth = 1;
	let j = i + 1;
	const chunks: string[] = [];
	let cur = "";
	while (j < css.length && depth) {
		if (css[j] === "/" && css[j + 1] === "*") {
			const c = skipComment(css, j);
			if (c.error) {
				errors.push(c.error);
				return { end: css.length, chunks: [] };
			}
			j = c.i;
			continue;
		}
		if (css[j] === '"' || css[j] === "'") {
			const end = scanString(css, j);
			if (end === -1) {
				errors.push("unterminated string");
				return { end: css.length, chunks: [] };
			}
			cur += css.slice(j, end);
			j = end;
			continue;
		}
		if (css[j] === "(") {
			depth += 1;
			cur += css[j];
			j += 1;
			continue;
		}
		if (css[j] === ")") {
			depth -= 1;
			if (!depth) {
				if (cur.trim()) chunks.push(cur.trim());
				return { end: j + 1, chunks };
			}
			cur += css[j];
			j += 1;
			continue;
		}
		if (css[j] === "," && depth === 1) {
			if (cur.trim()) chunks.push(cur.trim());
			cur = "";
			j += 1;
			continue;
		}
		cur += css[j];
		j += 1;
	}
	errors.push("unterminated function");
	return { end: css.length, chunks };
}

function urlValue(chunk: string): string {
	const t = chunk.trim();
	if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
		return cssUnescape(t.slice(1, -1));
	}
	return t.trim();
}

export function findBannedFunctions(css: string): string[] {
	const errors: string[] = [];
	let i = 0;
	while (i < css.length) {
		if (css[i] === "/" && css[i + 1] === "*") {
			const c = skipComment(css, i);
			if (c.error) {
				errors.push(c.error);
				break;
			}
			i = c.i;
			continue;
		}
		if (css[i] === '"' || css[i] === "'") {
			const end = scanString(css, i);
			if (end === -1) {
				errors.push("unterminated string");
				break;
			}
			i = end;
			continue;
		}
		if (isIdentChar(css[i]) || css[i] === "\\") {
			const { ident, i: after } = readIdent(css, i);
			const k = skipWsAndComments(css, after, errors);
			if (css[k] === "(") {
				const name = cssUnescape(ident).toLowerCase();
				const { end, chunks } = scanParenArgs(css, k, errors);
				if (BANNED_FUNCS.has(name)) {
					if (name === "url") {
						const v = chunks.length ? urlValue(chunks[0] as string) : "";
						if (v.startsWith("data:")) {
							if (v.length > MAX_DATA_URI) errors.push("data: URI over 8 KB");
						} else {
							errors.push(`external url() not allowed: ${v.slice(0, 80)}`);
						}
					} else {
						errors.push(`${name}() is not allowed`);
					}
				}
				i = end;
				continue;
			}
			i = after;
			continue;
		}
		i += 1;
	}
	return errors;
}

function hasStyleBreakout(css: string): boolean {
	if (/<\s*\/\s*style/i.test(css)) return true;
	return /<\s*\/\s*style/i.test(cssUnescape(css));
}

/** Manifest as validated: the fields core relies on, typed. */
export interface SkinManifest {
	id: string;
	name: string;
	version: string;
	core: string;
	tokenContract: 1;
	colorScheme: "light" | "dark";
	swatch: [string, string, string];
	fonts?: string;
	css?: string;
	preview?: string;
	description?: string;
	author?: string;
	license?: string;
	homepage?: string;
	colors?: SkinColorToken[];
	schemes?: SkinColorSchemeDef[];
	options?: SkinOptionDef[];
}

export function validateManifest(input: unknown): string[] {
	const errors: string[] = [];
	if (input === null || typeof input !== "object" || Array.isArray(input)) {
		return ["manifest: must be a JSON object"];
	}
	const m = input as Record<string, unknown>;
	for (const k of Object.keys(m)) {
		if (!MANIFEST_KEYS.has(k)) errors.push(`manifest: unknown field "${k}"`);
	}
	for (const k of ["id", "name", "version", "core", "tokenContract", "colorScheme", "swatch"]) {
		if (m[k] === undefined) errors.push(`manifest: missing "${k}"`);
	}
	if (m.id !== undefined && (typeof m.id !== "string" || !ID_PATTERN.test(m.id))) {
		errors.push(`manifest: bad id "${String(m.id)}"`);
	}
	if (typeof m.name === "string") {
		if (m.name.length < 1 || m.name.length > 60)
			errors.push("manifest: name must be 1–60 characters");
	} else if (m.name !== undefined) errors.push("manifest: name must be a string");
	if (
		m.version !== undefined &&
		(typeof m.version !== "string" || !VERSION_PATTERN.test(m.version))
	) {
		errors.push(`manifest: bad version "${String(m.version)}"`);
	}
	if (m.core !== undefined && (typeof m.core !== "string" || m.core.length < 1)) {
		errors.push("manifest: core must be a semver range string");
	}
	if (m.tokenContract !== undefined && m.tokenContract !== 1) {
		errors.push("manifest: tokenContract must be 1");
	}
	if (typeof m.description === "string" && m.description.length > 280) {
		errors.push("manifest: description over 280 characters");
	}
	if (m.colorScheme !== undefined && m.colorScheme !== "light" && m.colorScheme !== "dark") {
		errors.push(`manifest: colorScheme must be "light" or "dark"`);
	}
	if (m.fonts !== undefined) {
		if (typeof m.fonts !== "string" || !FONTS_PATTERN.test(m.fonts)) {
			errors.push(
				"manifest: fonts must be an anchored Google Fonts family= query (at most three families)",
			);
		}
	}
	if (m.swatch !== undefined) {
		if (
			!Array.isArray(m.swatch) ||
			m.swatch.length !== 3 ||
			m.swatch.some((c) => typeof c !== "string" || !HEX_PATTERN.test(c))
		) {
			errors.push("manifest: swatch must be three #RRGGBB colours");
		}
	}
	if (m.homepage !== undefined) {
		if (typeof m.homepage !== "string") errors.push("manifest: homepage must be a URI string");
		else {
			try {
				void new URL(m.homepage);
			} catch {
				errors.push("manifest: homepage must be a URI");
			}
		}
	}
	if (m.css !== undefined) {
		if (typeof m.css !== "string" || !CSS_FILE_PATTERN.test(m.css)) {
			errors.push(
				`manifest: css must be a file name in the skin directory, got "${String(m.css)}"`,
			);
		}
	}
	errors.push(...validateManifestColorFields(m));
	errors.push(...validateManifestOptionFields(m));
	return errors;
}

/**
 * The manifest's CSS file name (default `skin.css`), or an error. The
 * string-only counterpart of check-skin's `resolveCssPath`: a skin's CSS
 * must be a plain file name next to the manifest.
 */
export function cssFileName(cssField: unknown): { name: string } | { error: string } {
	const rel =
		cssField === undefined || cssField === null || cssField === "" ? "skin.css" : cssField;
	if (typeof rel !== "string") return { error: "manifest: css must be a file name" };
	if (rel.includes("\0")) return { error: "manifest: css path contains a null byte" };
	if (!CSS_FILE_PATTERN.test(rel)) {
		return { error: `manifest: css must be a file in the skin directory, got "${rel}"` };
	}
	return { name: rel };
}

// Media the merchant chose for a hero slide (its background image, video or embed, and the same
// media in the side-by-side panel). A skin may restyle it but never hide it: hiding it overrides
// the merchant's own content. The slide's Layout field decides full width vs side by side.
export const MERCHANT_CONTENT_CLASSES: ReadonlySet<string> = new Set([
	"hero-bg-media",
	"hero-bg-img",
	"hero-bg-video",
	"hero-bg-iframe",
	"hero-visual-photo",
]);

/** Class names used by core's storefront components and islands (generated). */
export const coreClasses = (): ReadonlySet<string> => CORE_CLASSES;

export interface SkinCheckResult {
	errors: string[];
	warnings: string[];
	bytes?: number;
	rules?: number;
}

function byteLength(s: string): number {
	return new TextEncoder().encode(s).length;
}

/**
 * check-skin's `checkSkin(dir)` over strings: the parsed manifest (or the
 * raw value an upload carried) and the CSS text.
 */
export function checkSkinSource(
	manifest: unknown,
	css: string,
	core: ReadonlySet<string> = CORE_CLASSES,
): SkinCheckResult {
	const errors: string[] = [];
	const warnings: string[] = [];
	errors.push(...validateManifest(manifest));
	const m = (
		manifest !== null && typeof manifest === "object" && !Array.isArray(manifest) ? manifest : {}
	) as Record<string, unknown>;
	const cssRes = cssFileName(m.css);
	if ("error" in cssRes) {
		errors.push(cssRes.error);
		return { errors, warnings };
	}
	const bytes = byteLength(css);
	if (bytes > MAX_BYTES) errors.push(`CSS is ${(bytes / 1024).toFixed(1)} KB (limit 40 KB)`);
	if (hasStyleBreakout(css)) errors.push("</style> breakout sequence is not allowed");

	const { rules, atRules, errors: parseErrors } = walk(css);
	errors.push(...parseErrors);
	errors.push(...findBannedFunctions(css));

	for (const a of atRules) {
		const name = atRuleName(a);
		if (BANNED_AT.has(name)) {
			errors.push(
				`@${name} is not allowed${name === "import" ? " (declare fonts in the manifest)" : ""}: ${a.slice(0, 60)}`,
			);
		}
	}

	const scope = typeof m.id === "string" ? `html[data-skin="${m.id}"]` : "html[data-skin]";
	const set = new Set<string>();
	const hidden = new Map<string, string[]>();
	let important = 0;
	let unscoped = 0;
	for (const r of rules) {
		for (const s of splitSelectors(r.selector)) {
			if (!s.startsWith(scope)) {
				unscoped += 1;
				if (unscoped <= 5) errors.push(`selector not scoped under ${scope}: ${s.slice(0, 80)}`);
			} else if (siblingEscapesRoot(s, scope)) {
				errors.push(`selector escapes the skin root with a sibling combinator: ${s.slice(0, 80)}`);
			}
			const isRoot = s === scope;
			for (const d of r.decls) {
				if (/!important/.test(d)) important += 1;
				const prop = (d.split(":")[0] as string).trim();
				if (isRoot && prop.startsWith("--")) set.add(prop);
				if (isHidingDecl(d)) {
					const classes = [...s.matchAll(/\.([a-z][a-z0-9_-]+)/gi)].map((x) => x[1] as string);
					const hitsCore = classes.filter((c) => core.has(c));
					const hitsContent = classes.filter((c) => MERCHANT_CONTENT_CLASSES.has(c));
					const key = hitsCore.length ? "core" : hitsContent.length ? "content" : "template";
					const list = hidden.get(key) || [];
					list.push(`${s.slice(0, 70)} { ${d.slice(0, 40)} }`);
					hidden.set(key, list);
				}
			}
		}
	}
	if (unscoped > 5) errors.push(`…and ${unscoped - 5} more unscoped selectors`);
	if (typeof m.id === "string") {
		const missing = REQUIRED_TOKENS.filter((t) => !set.has(t));
		if (missing.length) errors.push(`required tokens not set on ${scope}: ${missing.join(" ")}`);
	}
	for (const h of hidden.get("core") || []) errors.push(`hides or reorders a core component: ${h}`);
	for (const h of hidden.get("content") || [])
		errors.push(`hides the merchant's hero media (style it, don't hide it): ${h}`);
	const tpl = hidden.get("template") || [];
	if (tpl.length)
		warnings.push(`hides or reorders ${tpl.length} template (non-core) element(s), e.g. ${tpl[0]}`);
	if (important) warnings.push(`${important} declaration(s) use !important`);
	if (/@keyframes|animation\s*:/.test(css) && !/prefers-reduced-motion\s*:\s*reduce/.test(css))
		errors.push("uses animation without a prefers-reduced-motion: reduce block");
	return { errors, warnings, bytes, rules: rules.length };
}

/**
 * Parse with postcss and print the tree back, without comments. Only this
 * text is stored and served, so what the browser gets is CSS a real parser
 * accepted, not the uploaded bytes.
 */
export function reserializeCss(css: string): { css: string } | { error: string } {
	try {
		const root = postcss.parse(css);
		root.walkComments((comment) => {
			comment.remove();
		});
		return { css: root.toString() };
	} catch (err) {
		const reason =
			err && typeof err === "object" && "reason" in err && typeof err.reason === "string"
				? err.reason
				: err instanceof Error
					? err.message
					: String(err);
		const line =
			err && typeof err === "object" && "line" in err && typeof err.line === "number"
				? ` (line ${err.line})`
				: "";
		return { error: `CSS could not be parsed: ${reason}${line}` };
	}
}

/** First 16 hex characters of the SHA-256 of `text` (Web Crypto). */
export async function skinHash(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("")
		.slice(0, 16);
}

export interface SkinValidation {
	ok: boolean;
	errors: string[];
	warnings: string[];
	/** The manifest without `$schema`, when it is valid. */
	manifest: SkinManifest | null;
	/** postcss re-serialised CSS, when the skin is valid. */
	css: string | null;
	/** Hash of `css`, when the skin is valid. */
	hash: string | null;
	/** Byte size of `css`, when the skin is valid. */
	size: number | null;
}

/**
 * Validate a skin for storage: check-skin's rules on the CSS as uploaded,
 * postcss parse and re-serialise, then the same rules again on the text that
 * will be served. Returns the re-serialised CSS and its hash when valid.
 */
export async function validateSkin(
	input: { manifest: unknown; css: unknown },
	core: ReadonlySet<string> = CORE_CLASSES,
): Promise<SkinValidation> {
	const fail = (errors: string[], warnings: string[] = []): SkinValidation => ({
		ok: false,
		errors,
		warnings,
		manifest: null,
		css: null,
		hash: null,
		size: null,
	});
	if (typeof input.css !== "string") return fail(["css must be a string"]);
	const first = checkSkinSource(input.manifest, input.css, core);
	if (first.errors.length) return fail(first.errors, first.warnings);
	const printed = reserializeCss(input.css);
	if ("error" in printed) return fail([printed.error], first.warnings);
	// The served text must pass too (it always should: printing only drops comments).
	const second = checkSkinSource(input.manifest, printed.css, core);
	if (second.errors.length) return fail(second.errors, first.warnings);
	const { $schema: _schema, ...rest } = input.manifest as Record<string, unknown>;
	return {
		ok: true,
		errors: [],
		warnings: first.warnings,
		manifest: rest as unknown as SkinManifest,
		css: printed.css,
		hash: await skinHash(printed.css),
		size: byteLength(printed.css),
	};
}
