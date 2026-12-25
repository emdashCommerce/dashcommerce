#!/usr/bin/env node
// Draft validator for DashCommerce skins (docs/specs/templates-and-skins.md §4.2).
// No dependencies. Usage:
//   node docs/specs/tools/check-skin.mjs <skin-dir> [<skin-dir>...]
// A skin dir holds dashcommerce-skin.json and the CSS file it names (default skin.css).
// Exits 1 when any skin has errors. Warnings never fail the check.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");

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
];
export const MAX_BYTES = 40 * 1024;
export const MAX_DATA_URI = 8 * 1024;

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

// Anchored Google Fonts css2 family= query: 1–3 families, no extra parameters.
const FONT_NAME = "[A-Za-z][A-Za-z0-9]*(?:\\+[A-Za-z][A-Za-z0-9]*)*";
const FONT_AXES = "[a-z]{3,5}(?:,[a-z]{3,5})*";
const FONT_NUM = "\\d+(?:\\.\\d+)?(?:\\.\\.\\d+(?:\\.\\d+)?)?";
const FONT_TUPLE = `${FONT_NUM}(?:,${FONT_NUM})*`;
const FONT_VALUES = `${FONT_TUPLE}(?:;${FONT_TUPLE})*`;
const FONT_SPEC = `${FONT_NAME}(?::${FONT_AXES}@${FONT_VALUES})?`;
export const FONTS_PATTERN_SOURCE = `^family=${FONT_SPEC}(?:&family=${FONT_SPEC}){0,2}$`;
export const FONTS_PATTERN = new RegExp(FONTS_PATTERN_SOURCE);
export const CSS_FILE_PATTERN = /^[A-Za-z0-9._-]+\.css$/;
export const ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
export const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;
export const CSS_TOKEN_PATTERN = /^--[a-z][a-z0-9-]{0,39}$/;
export const SCHEME_ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;
export const MAX_COLOR_TOKENS = 32;
export const MAX_COLOR_SCHEMES = 16;
export const MAX_COLOR_VALUE_LENGTH = 64;
export const OPTION_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9-]{0,39}$/;
export const OPTION_ATTR_PATTERN = /^data-[a-z0-9-]+$/;
export const OPTION_TOKEN_PATTERN = /^--[a-z0-9-]+$/;
export const RESERVED_OPTION_ATTRS = new Set(["data-skin"]);
export const MAX_SKIN_OPTIONS = 32;
export const MAX_OPTION_CHOICES = 24;
export const MAX_OPTION_VALUE_LENGTH = 64;
export const MAX_OPTION_LABEL_LENGTH = 40;
export const MAX_OPTION_DESCRIPTION_LENGTH = 160;
export const MAX_OPTION_GROUP_LENGTH = 40;
export const MAX_OPTION_ATTR_LENGTH = 64;
export const MAX_OPTION_TOKEN_LENGTH = 64;
const UNSAFE_OPTION_VALUE = /[{};<>"'\\]/;

function hasControlChars(s) {
	for (let i = 0; i < s.length; i++) {
		if ((s.charCodeAt(i) ?? 0) < 32) return true;
	}
	return false;
}
export const SKIN_COLOR_ROLES = [
	"brand",
	"accent",
	"background",
	"surface",
	"text",
	"muted",
	"border",
	"button-text",
];

const SAFE_HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_RGB =
	/^rgba?\(\s*(?:\d{1,3}%?)\s*(?:[, ]\s*(?:\d{1,3}%?)){2}(?:\s*[,/]\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i;
const SAFE_HSL =
	/^hsla?\(\s*-?\d+(?:\.\d+)?(?:deg)?\s*(?:[, ]\s*\d{1,3}%){2}(?:\s*[,/]\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i;
const BANNED_IN_COLOR = /[<>"'\\]|url\s*\(|var\s*\(|calc\s*\(|expression\s*\(|\/\*|--/i;

export function sanitizeCssColor(value) {
	if (typeof value !== "string") return null;
	const s = value.trim();
	if (s.length < 4 || s.length > MAX_COLOR_VALUE_LENGTH) return null;
	if (BANNED_IN_COLOR.test(s)) return null;
	if (SAFE_HEX.test(s)) return s.toLowerCase();
	if (SAFE_RGB.test(s) || SAFE_HSL.test(s)) return s.replace(/\s+/g, " ");
	return null;
}

function parseColorTokens(input, errors) {
	if (input === undefined) return [];
	if (!Array.isArray(input)) {
		errors.push("manifest: colors must be an array");
		return [];
	}
	if (input.length > MAX_COLOR_TOKENS) {
		errors.push(`manifest: colors has more than ${MAX_COLOR_TOKENS} tokens`);
	}
	const out = [];
	const seen = new Set();
	for (let i = 0; i < input.length && i < MAX_COLOR_TOKENS; i++) {
		const r = input[i];
		if (r === null || typeof r !== "object" || Array.isArray(r)) {
			errors.push(`manifest: colors[${i}] must be an object`);
			continue;
		}
		for (const k of Object.keys(r)) {
			if (k !== "token" && k !== "label" && k !== "default" && k !== "role") {
				errors.push(`manifest: colors[${i}] unknown field "${k}"`);
			}
		}
		if (typeof r.token !== "string" || !CSS_TOKEN_PATTERN.test(r.token.trim())) {
			errors.push(`manifest: colors[${i}] has a bad token`);
			continue;
		}
		const token = r.token.trim();
		if (seen.has(token)) {
			errors.push(`manifest: colors token "${token}" is duplicated`);
			continue;
		}
		seen.add(token);
		if (typeof r.label !== "string" || r.label.trim().length < 1 || r.label.length > 40) {
			errors.push(`manifest: colors[${i}] label must be 1–40 characters`);
			continue;
		}
		let fallback;
		if (r.default !== undefined) {
			const c = sanitizeCssColor(r.default);
			if (!c) {
				errors.push(`manifest: colors[${i}] default is not a hex, rgb() or hsl() colour`);
				continue;
			}
			fallback = c;
		}
		if (r.role !== undefined && !SKIN_COLOR_ROLES.includes(r.role)) {
			errors.push(`manifest: colors[${i}] role is not a known colour role`);
			continue;
		}
		out.push({
			token,
			label: r.label.trim(),
			...(fallback ? { default: fallback } : {}),
			...(r.role ? { role: r.role } : {}),
		});
	}
	return out;
}

function parseColorSchemes(input, tokenSet, errors) {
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
	const out = [];
	const seen = new Set();
	for (let i = 0; i < input.length && i < MAX_COLOR_SCHEMES; i++) {
		const r = input[i];
		if (r === null || typeof r !== "object" || Array.isArray(r)) {
			errors.push(`manifest: schemes[${i}] must be an object`);
			continue;
		}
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
		const values = {};
		for (const [k, v] of Object.entries(r.values)) {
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

export function validateManifestColorFields(m) {
	const errors = [];
	const hasColors = m.colors !== undefined;
	const hasSchemes = m.schemes !== undefined;
	if (!hasColors && !hasSchemes) return errors;
	const tokens = parseColorTokens(m.colors, errors);
	if (hasSchemes) {
		if (!hasColors) {
			errors.push("manifest: schemes requires colors");
			return errors;
		}
		parseColorSchemes(m.schemes, new Set(tokens.map((t) => t.token)), errors);
	}
	return errors;
}

function sanitizeOptionValue(value) {
	if (typeof value !== "string") return null;
	const s = value.trim();
	if (s.length < 1 || s.length > MAX_OPTION_VALUE_LENGTH) return null;
	if (UNSAFE_OPTION_VALUE.test(s) || hasControlChars(s)) return null;
	return s;
}

function optionLabelOk(value, max = MAX_OPTION_LABEL_LENGTH) {
	return typeof value === "string" && value.trim().length >= 1 && value.length <= max;
}

function parseOptionChoices(input, index, errors) {
	if (!Array.isArray(input)) {
		errors.push(`manifest: options[${index}] choices must be an array`);
		return null;
	}
	if (input.length === 0) {
		errors.push(`manifest: options[${index}] must have at least one choice`);
		return null;
	}
	if (input.length > MAX_OPTION_CHOICES) {
		errors.push(`manifest: options[${index}] has more than ${MAX_OPTION_CHOICES} choices`);
	}
	const out = [];
	const seen = new Set();
	for (let j = 0; j < input.length && j < MAX_OPTION_CHOICES; j++) {
		const r = input[j];
		if (r === null || typeof r !== "object" || Array.isArray(r)) {
			errors.push(`manifest: options[${index}] choices[${j}] must be an object`);
			continue;
		}
		for (const k of Object.keys(r)) {
			if (k !== "value" && k !== "label") {
				errors.push(`manifest: options[${index}] choices[${j}] unknown field "${k}"`);
			}
		}
		const value = sanitizeOptionValue(r.value);
		if (!value) {
			errors.push(`manifest: options[${index}] choices[${j}] has a bad value`);
			continue;
		}
		if (seen.has(value)) {
			errors.push(`manifest: options[${index}] choice value "${value}" is duplicated`);
			continue;
		}
		seen.add(value);
		if (!optionLabelOk(r.label)) {
			errors.push(
				`manifest: options[${index}] choices[${j}] label must be 1–${MAX_OPTION_LABEL_LENGTH} characters`,
			);
			continue;
		}
		out.push({ value, label: r.label.trim() });
	}
	return out;
}

const OPTION_FIELDS = new Set([
	"id",
	"label",
	"type",
	"attr",
	"token",
	"default",
	"choices",
	"group",
	"description",
]);

export function parseOptionDefs(input, errors) {
	if (input === undefined) return [];
	if (!Array.isArray(input)) {
		errors.push("manifest: options must be an array");
		return [];
	}
	if (input.length > MAX_SKIN_OPTIONS) {
		errors.push(`manifest: options has more than ${MAX_SKIN_OPTIONS} entries`);
	}
	const out = [];
	const seenIds = new Set();
	const seenAttrs = new Set();
	const seenTokens = new Set();
	for (let i = 0; i < input.length && i < MAX_SKIN_OPTIONS; i++) {
		const r = input[i];
		if (r === null || typeof r !== "object" || Array.isArray(r)) {
			errors.push(`manifest: options[${i}] must be an object`);
			continue;
		}
		for (const k of Object.keys(r)) {
			if (!OPTION_FIELDS.has(k)) {
				errors.push(`manifest: options[${i}] unknown field "${k}"`);
			}
		}
		if (typeof r.id !== "string" || r.id !== r.id.trim() || !OPTION_ID_PATTERN.test(r.id)) {
			errors.push(`manifest: options[${i}] has a bad id`);
			continue;
		}
		const id = r.id;
		if (seenIds.has(id)) {
			errors.push(`manifest: options id "${id}" is duplicated`);
			continue;
		}
		seenIds.add(id);
		if (!optionLabelOk(r.label)) {
			errors.push(`manifest: options[${i}] label must be 1–${MAX_OPTION_LABEL_LENGTH} characters`);
			continue;
		}
		if (r.type !== "select" && r.type !== "toggle") {
			errors.push(`manifest: options[${i}] type must be "select" or "toggle"`);
			continue;
		}
		let attr;
		if (r.attr !== undefined) {
			if (typeof r.attr === "string" && RESERVED_OPTION_ATTRS.has(r.attr)) {
				errors.push(`manifest: options[${i}] attr "${r.attr}" is reserved`);
				continue;
			}
			if (
				typeof r.attr !== "string" ||
				r.attr !== r.attr.trim() ||
				r.attr.length > MAX_OPTION_ATTR_LENGTH ||
				!OPTION_ATTR_PATTERN.test(r.attr)
			) {
				errors.push(`manifest: options[${i}] attr must match data-[a-z0-9-]+`);
				continue;
			}
			attr = r.attr;
			if (seenAttrs.has(attr)) {
				errors.push(`manifest: options attr "${attr}" is duplicated`);
				continue;
			}
			seenAttrs.add(attr);
		}
		let token;
		if (r.token !== undefined) {
			if (
				typeof r.token !== "string" ||
				r.token !== r.token.trim() ||
				r.token.length > MAX_OPTION_TOKEN_LENGTH ||
				!OPTION_TOKEN_PATTERN.test(r.token)
			) {
				errors.push(`manifest: options[${i}] token must match --[a-z0-9-]+`);
				continue;
			}
			token = r.token;
			if (seenTokens.has(token)) {
				errors.push(`manifest: options token "${token}" is duplicated`);
				continue;
			}
			seenTokens.add(token);
		}
		let group;
		if (r.group !== undefined) {
			if (!optionLabelOk(r.group, MAX_OPTION_GROUP_LENGTH)) {
				errors.push(
					`manifest: options[${i}] group must be 1–${MAX_OPTION_GROUP_LENGTH} characters`,
				);
				continue;
			}
			group = r.group.trim();
		}
		let description;
		if (r.description !== undefined) {
			if (
				typeof r.description !== "string" ||
				r.description.trim().length < 1 ||
				r.description.length > MAX_OPTION_DESCRIPTION_LENGTH
			) {
				errors.push(
					`manifest: options[${i}] description must be 1–${MAX_OPTION_DESCRIPTION_LENGTH} characters`,
				);
				continue;
			}
			description = r.description.trim();
		}
		if (r.type === "select") {
			if (r.choices === undefined) {
				errors.push(`manifest: options[${i}] choices are required for type "select"`);
				continue;
			}
			const choices = parseOptionChoices(r.choices, i, errors);
			if (!choices || choices.length === 0) continue;
			const fallback = sanitizeOptionValue(r.default);
			if (!fallback) {
				errors.push(`manifest: options[${i}] default is not a safe value`);
				continue;
			}
			if (!choices.some((c) => c.value === fallback)) {
				errors.push(`manifest: options[${i}] default must match a choice value`);
				continue;
			}
			out.push({
				id,
				label: r.label.trim(),
				type: "select",
				default: fallback,
				choices,
				...(attr ? { attr } : {}),
				...(token ? { token } : {}),
				...(group ? { group } : {}),
				...(description ? { description } : {}),
			});
			continue;
		}
		if (r.choices !== undefined) {
			errors.push(`manifest: options[${i}] choices must not be set for type "toggle"`);
			continue;
		}
		if (typeof r.default !== "boolean") {
			errors.push(`manifest: options[${i}] default must be a boolean for type "toggle"`);
			continue;
		}
		out.push({
			id,
			label: r.label.trim(),
			type: "toggle",
			default: r.default,
			...(attr ? { attr } : {}),
			...(token ? { token } : {}),
			...(group ? { group } : {}),
			...(description ? { description } : {}),
		});
	}
	return out;
}

export function validateManifestOptionFields(m) {
	const errors = [];
	parseOptionDefs(m.options, errors);
	return errors;
}

const BANNED_AT = new Set(["import", "font-face", "namespace", "charset"]);
const BANNED_FUNCS = new Set(["url", "image-set", "-webkit-image-set"]);

export function cssUnescape(s) {
	return s
		.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?/g, (_, hex) => {
			const code = Number.parseInt(hex, 16);
			if (code === 0) return "\uFFFD";
			try {
				return String.fromCodePoint(code);
			} catch {
				return "\uFFFD";
			}
		})
		.replace(/\\(.)/g, "$1");
}

function isIdentChar(ch) {
	return ch !== undefined && /[A-Za-z0-9_\-]/.test(ch);
}

/** Scan a quoted string starting at `i`. Returns the index after the closer, or -1 if unterminated. */
function scanString(css, i) {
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

function skipComment(css, i) {
	if (css[i] === "/" && css[i + 1] === "*") {
		const end = css.indexOf("*/", i + 2);
		if (end === -1) return { i: css.length, error: "unterminated comment" };
		return { i: end + 2 };
	}
	return { i };
}

function skipWsAndComments(css, start, errors) {
	let i = start;
	for (;;) {
		while (i < css.length && /\s/.test(css[i])) i += 1;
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

function readIdent(css, start) {
	if (!(isIdentChar(css[start]) || css[start] === "\\")) return { ident: "", i: start };
	let i = start;
	while (i < css.length) {
		if (css[i] === "\\") {
			i += 1;
			if (i >= css.length) break;
			if (/[0-9a-fA-F]/.test(css[i])) {
				let n = 0;
				while (n < 6 && i < css.length && /[0-9a-fA-F]/.test(css[i])) {
					i += 1;
					n += 1;
				}
				if (i < css.length && /[ \t\r\n\f]/.test(css[i])) i += 1;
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

function skipSimpleSelectorPart(sel, start) {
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
		while (i < sel.length && /[A-Za-z0-9_-]/.test(sel[i])) i += 1;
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
		while (i < sel.length && /[A-Za-z0-9_-]/.test(sel[i])) i += 1;
		return i;
	}
	return i + 1;
}

/** True when the first combinator after the skin root is a sibling combinator. */
export function siblingEscapesRoot(selector, scope) {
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
	while (i < selector.length && /\s/.test(selector[i])) i += 1;
	return selector[i] === "+" || selector[i] === "~";
}

export function splitSelectors(sel) {
	const out = [];
	let depth = 0;
	let cur = "";
	for (let i = 0; i < sel.length; i++) {
		const c = sel[i];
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

function splitDecls(body, errors) {
	const decls = [];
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

function isZeroLength(val) {
	return /^0+(\.0+)?(?:px|em|rem|%|vh|vw|dvh|svh|pt|ex|ch)?$/i.test(val);
}

export function isHidingDecl(d) {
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

function atRuleName(head) {
	const m = head.match(/^@([^\s{(]+)/);
	if (!m) return "";
	return cssUnescape(m[1]).toLowerCase();
}

/**
 * Minimal CSS walker: yields { selector, decls, at } for every style rule, and at-rules seen.
 * Comments inside strings are not treated as comments. Unterminated strings error instead of looping.
 */
export function walk(input) {
	const css = input;
	const rules = [];
	const atRules = [];
	const errors = [];
	let i = 0;
	const stack = [];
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
		const ch = css[i];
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
					if (depth) j += 1;
					else j += 1;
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

function scanParenArgs(css, i, errors) {
	// i points at '('
	let depth = 1;
	let j = i + 1;
	const chunks = [];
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

function urlValue(chunk) {
	const t = chunk.trim();
	if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
		return cssUnescape(t.slice(1, -1));
	}
	return t.trim();
}

export function findBannedFunctions(css) {
	const errors = [];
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
						const v = chunks.length ? urlValue(chunks[0]) : "";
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

function hasStyleBreakout(css) {
	if (/<\s*\/\s*style/i.test(css)) return true;
	return /<\s*\/\s*style/i.test(cssUnescape(css));
}

export function validateManifest(m) {
	const errors = [];
	if (m === null || typeof m !== "object" || Array.isArray(m)) {
		return ["manifest: must be a JSON object"];
	}
	for (const k of Object.keys(m)) {
		if (!MANIFEST_KEYS.has(k)) errors.push(`manifest: unknown field "${k}"`);
	}
	for (const k of ["id", "name", "version", "core", "tokenContract", "colorScheme", "swatch"]) {
		if (m[k] === undefined) errors.push(`manifest: missing "${k}"`);
	}
	if (m.id !== undefined && (typeof m.id !== "string" || !ID_PATTERN.test(m.id))) {
		errors.push(`manifest: bad id "${m.id}"`);
	}
	if (typeof m.name === "string") {
		if (m.name.length < 1 || m.name.length > 60)
			errors.push("manifest: name must be 1–60 characters");
	} else if (m.name !== undefined) errors.push("manifest: name must be a string");
	if (
		m.version !== undefined &&
		(typeof m.version !== "string" || !VERSION_PATTERN.test(m.version))
	) {
		errors.push(`manifest: bad version "${m.version}"`);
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
			errors.push(`manifest: css must be a file name in the skin directory, got "${m.css}"`);
		}
	}
	errors.push(...validateManifestColorFields(m));
	errors.push(...validateManifestOptionFields(m));
	return errors;
}

export function resolveCssPath(dir, cssField) {
	const rel =
		cssField === undefined || cssField === null || cssField === "" ? "skin.css" : cssField;
	if (typeof rel !== "string") return { error: "manifest: css must be a file name" };
	if (rel.includes("\0")) return { error: "manifest: css path contains a null byte" };
	if (!CSS_FILE_PATTERN.test(rel)) {
		return { error: `manifest: css must be a file in the skin directory, got "${rel}"` };
	}
	const resolved = resolve(dir, rel);
	const fromDir = relative(resolve(dir), resolved);
	if (
		!fromDir ||
		fromDir.startsWith("..") ||
		isAbsolute(fromDir) ||
		fromDir.split(/[\\/]/).includes("..")
	) {
		return { error: `manifest: css path escapes the skin directory: ${rel}` };
	}
	return { path: resolved };
}

// Media the merchant chose for a hero slide (its background image, video or embed, and the same
// media in the side-by-side panel). A skin may restyle it but never hide it: hiding it overrides
// the merchant's own content. The slide's Layout field decides full width vs side by side.
export const MERCHANT_CONTENT_CLASSES = new Set([
	"hero-bg-media",
	"hero-bg-img",
	"hero-bg-video",
	"hero-bg-iframe",
	"hero-visual-photo",
]);

// Class names used by core's storefront components and islands: a skin may restyle them but not hide or reorder them.
export function coreClasses(root = repo) {
	const roots = ["packages/core/src/astro/components", "packages/core/src/astro/islands"].map((p) =>
		join(root, p),
	);
	const names = new Set();
	for (const dir of roots) {
		if (!existsSync(dir)) continue;
		for (const f of readdirSync(dir)) {
			const src = readFileSync(join(dir, f), "utf8");
			for (const m of src.matchAll(/class(?:Name)?=["'`{]([^"'`}]+)["'`}]/g))
				for (const c of m[1].split(/\s+/)) if (/^[a-z][a-z0-9_-]+$/i.test(c)) names.add(c);
		}
	}
	return names;
}

export function checkSkin(dir, core = coreClasses()) {
	const errors = [];
	const warnings = [];
	const manifestPath = join(dir, "dashcommerce-skin.json");
	if (!existsSync(manifestPath)) return { errors: ["missing dashcommerce-skin.json"], warnings };
	let m;
	try {
		m = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (err) {
		return {
			errors: [`manifest is not valid JSON: ${err instanceof Error ? err.message : err}`],
			warnings,
		};
	}
	errors.push(...validateManifest(m));
	const cssRes = resolveCssPath(dir, m.css);
	if (cssRes.error) {
		errors.push(cssRes.error);
		return { errors, warnings };
	}
	if (!existsSync(cssRes.path))
		return { errors: [...errors, `missing ${m.css || "skin.css"}`], warnings };
	const css = readFileSync(cssRes.path, "utf8");
	const bytes = statSync(cssRes.path).size;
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
	const set = new Set();
	const hidden = new Map();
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
				const prop = d.split(":")[0].trim();
				if (isRoot && prop.startsWith("--")) set.add(prop);
				if (isHidingDecl(d)) {
					const classes = [...s.matchAll(/\.([a-z][a-z0-9_-]+)/gi)].map((x) => x[1]);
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

function isCli() {
	const argv1 = process.argv[1];
	if (!argv1) return false;
	try {
		return pathToFileURL(resolve(argv1)).href === import.meta.url;
	} catch {
		return false;
	}
}

if (isCli()) {
	const dirs = process.argv.slice(2);
	if (!dirs.length) {
		console.error("usage: node check-skin.mjs <skin-dir>...");
		process.exit(2);
	}
	const core = coreClasses();
	let failed = 0;
	for (const d of dirs) {
		const r = checkSkin(resolve(d), core);
		const ok = !r.errors.length;
		failed += ok ? 0 : 1;
		console.log(
			`${ok ? "✓" : "✗"} ${d}${r.bytes ? ` (${(r.bytes / 1024).toFixed(1)} KB, ${r.rules} rules)` : ""}`,
		);
		for (const e of r.errors) console.log(`  error: ${e}`);
		for (const w of r.warnings) console.log(`  warn:  ${w}`);
	}
	process.exit(failed ? 1 : 0);
}
