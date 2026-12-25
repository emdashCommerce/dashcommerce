/**
 * Manifest-driven skin customisation options (docs/specs/templates-and-skins.md
 * §4.6). A skin zip may declare `options` on `dashcommerce-skin.json`; Admin
 * renders them, and the storefront applies saved values as HTML `data-*`
 * attributes and CSS custom properties.
 *
 * Lives in `src/astro` so the storefront helper, the plugin validator and
 * the admin bundle share one sanitiser. No imports outside this folder.
 *
 * Untrusted zips cannot inject HTML or CSS: option ids, attribute names,
 * tokens, and values are tightly matched; choice values reject `{};<>`
 * and quotes.
 */

import { SKIN_ID_PATTERN } from "./skin-contract";

export const OPTION_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9-]{0,39}$/;
/** HTML data attribute a skin may set on `<html>`. */
export const OPTION_ATTR_PATTERN = /^data-[a-z0-9-]+$/;
/** CSS custom property a skin may emit for an option. */
export const OPTION_TOKEN_PATTERN = /^--[a-z0-9-]+$/;
/** Core already sets this on `<html>` for the active skin id. */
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
const CSS_IDENT_VALUE = /^[a-zA-Z0-9._-]+$/;

function hasControlChars(s: string): boolean {
	for (let i = 0; i < s.length; i++) {
		if ((s.charCodeAt(i) ?? 0) < 32) return true;
	}
	return false;
}

export type SkinOptionChoice = { value: string; label: string };

export type SkinOptionDef = {
	id: string;
	label: string;
	type: "select" | "toggle";
	attr?: string;
	token?: string;
	default: string | boolean;
	choices?: SkinOptionChoice[];
	group?: string;
	description?: string;
};

/** Effective values for one skin (`optionId` → value). */
export type SkinOptionValues = Record<string, string | boolean>;

/** Per-store saved overrides (`storefrontSkinOptions`). */
export type StorefrontSkinOptions = Record<string, SkinOptionValues>;

function exactPattern(value: unknown, pattern: RegExp, maxLen?: number): string | null {
	if (typeof value !== "string") return null;
	if (value !== value.trim()) return null;
	if (maxLen !== undefined && value.length > maxLen) return null;
	return pattern.test(value) ? value : null;
}

export function sanitizeOptionId(value: unknown): string | null {
	return exactPattern(value, OPTION_ID_PATTERN);
}

export function sanitizeOptionAttr(value: unknown): string | null {
	const s = exactPattern(value, OPTION_ATTR_PATTERN, MAX_OPTION_ATTR_LENGTH);
	if (!s || RESERVED_OPTION_ATTRS.has(s)) return null;
	return s;
}

export function isReservedOptionAttr(value: unknown): boolean {
	return typeof value === "string" && RESERVED_OPTION_ATTRS.has(value);
}

export function sanitizeOptionToken(value: unknown): string | null {
	return exactPattern(value, OPTION_TOKEN_PATTERN, MAX_OPTION_TOKEN_LENGTH);
}

/**
 * A choice value or toggle string the storefront may write as a `data-*`
 * attribute or a CSS custom property. Rejects HTML/CSS breakout characters.
 */
export function sanitizeOptionValue(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const s = value.trim();
	if (s.length < 1 || s.length > MAX_OPTION_VALUE_LENGTH) return null;
	if (UNSAFE_OPTION_VALUE.test(s) || hasControlChars(s)) return null;
	return s;
}

function labelOk(value: unknown, max = MAX_OPTION_LABEL_LENGTH): value is string {
	return typeof value === "string" && value.trim().length >= 1 && value.length <= max;
}

function parseChoices(input: unknown, index: number, errors: string[]): SkinOptionChoice[] | null {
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
	const out: SkinOptionChoice[] = [];
	const seen = new Set<string>();
	for (let j = 0; j < input.length && j < MAX_OPTION_CHOICES; j++) {
		const row = input[j];
		if (row === null || typeof row !== "object" || Array.isArray(row)) {
			errors.push(`manifest: options[${index}] choices[${j}] must be an object`);
			continue;
		}
		const r = row as Record<string, unknown>;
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
		if (!labelOk(r.label)) {
			errors.push(
				`manifest: options[${index}] choices[${j}] label must be 1–${MAX_OPTION_LABEL_LENGTH} characters`,
			);
			continue;
		}
		out.push({ value, label: (r.label as string).trim() });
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

/** Validate optional `options` on a skin manifest. Omitted is fine. */
export function validateManifestOptionFields(manifest: Record<string, unknown>): string[] {
	const errors: string[] = [];
	parseOptionDefs(manifest.options, errors);
	return errors;
}

export function parseOptionDefs(input: unknown, errors: string[] = []): SkinOptionDef[] {
	if (input === undefined) return [];
	if (!Array.isArray(input)) {
		errors.push("manifest: options must be an array");
		return [];
	}
	if (input.length > MAX_SKIN_OPTIONS) {
		errors.push(`manifest: options has more than ${MAX_SKIN_OPTIONS} entries`);
	}
	const out: SkinOptionDef[] = [];
	const seenIds = new Set<string>();
	const seenAttrs = new Set<string>();
	const seenTokens = new Set<string>();
	for (let i = 0; i < input.length && i < MAX_SKIN_OPTIONS; i++) {
		const row = input[i];
		if (row === null || typeof row !== "object" || Array.isArray(row)) {
			errors.push(`manifest: options[${i}] must be an object`);
			continue;
		}
		const r = row as Record<string, unknown>;
		for (const k of Object.keys(r)) {
			if (!OPTION_FIELDS.has(k)) {
				errors.push(`manifest: options[${i}] unknown field "${k}"`);
			}
		}
		const id = sanitizeOptionId(r.id);
		if (!id) {
			errors.push(`manifest: options[${i}] has a bad id`);
			continue;
		}
		if (seenIds.has(id)) {
			errors.push(`manifest: options id "${id}" is duplicated`);
			continue;
		}
		seenIds.add(id);
		if (!labelOk(r.label)) {
			errors.push(`manifest: options[${i}] label must be 1–${MAX_OPTION_LABEL_LENGTH} characters`);
			continue;
		}
		if (r.type !== "select" && r.type !== "toggle") {
			errors.push(`manifest: options[${i}] type must be "select" or "toggle"`);
			continue;
		}
		let attr: string | undefined;
		if (r.attr !== undefined) {
			if (isReservedOptionAttr(r.attr)) {
				errors.push(`manifest: options[${i}] attr "${String(r.attr)}" is reserved`);
				continue;
			}
			const a = sanitizeOptionAttr(r.attr);
			if (!a) {
				errors.push(`manifest: options[${i}] attr must match data-[a-z0-9-]+`);
				continue;
			}
			if (seenAttrs.has(a)) {
				errors.push(`manifest: options attr "${a}" is duplicated`);
				continue;
			}
			seenAttrs.add(a);
			attr = a;
		}
		let token: string | undefined;
		if (r.token !== undefined) {
			const t = sanitizeOptionToken(r.token);
			if (!t) {
				errors.push(`manifest: options[${i}] token must match --[a-z0-9-]+`);
				continue;
			}
			if (seenTokens.has(t)) {
				errors.push(`manifest: options token "${t}" is duplicated`);
				continue;
			}
			seenTokens.add(t);
			token = t;
		}
		let group: string | undefined;
		if (r.group !== undefined) {
			if (!labelOk(r.group, MAX_OPTION_GROUP_LENGTH)) {
				errors.push(
					`manifest: options[${i}] group must be 1–${MAX_OPTION_GROUP_LENGTH} characters`,
				);
				continue;
			}
			group = r.group.trim();
		}
		let description: string | undefined;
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
			const choices = parseChoices(r.choices, i, errors);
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

/** Read `options` from a validated manifest (or index entry). */
export function optionFieldsFrom(input: unknown): SkinOptionDef[] {
	if (!input || typeof input !== "object" || Array.isArray(input)) return [];
	const errors: string[] = [];
	const defs = parseOptionDefs((input as Record<string, unknown>).options, errors);
	return errors.length ? [] : defs;
}

/**
 * Coerce a stored `storefrontSkinOptions` setting. Unknown ids and unsafe
 * values are dropped. Returns `{}` when the value is unusable.
 */
export function parseSkinOptionsSetting(input: unknown): StorefrontSkinOptions {
	if (!input || typeof input !== "object" || Array.isArray(input)) return {};
	const out: StorefrontSkinOptions = {};
	for (const [skinId, raw] of Object.entries(input as Record<string, unknown>)) {
		if (!SKIN_ID_PATTERN.test(skinId)) continue;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
		const values: SkinOptionValues = {};
		let n = 0;
		for (const [optionId, v] of Object.entries(raw as Record<string, unknown>)) {
			if (n >= MAX_SKIN_OPTIONS) break;
			if (!sanitizeOptionId(optionId)) continue;
			if (typeof v === "boolean") {
				values[optionId] = v;
				n += 1;
				continue;
			}
			const s = sanitizeOptionValue(v);
			if (!s) continue;
			values[optionId] = s;
			n += 1;
		}
		out[skinId] = values;
	}
	return out;
}

function coerceValue(def: SkinOptionDef, raw: unknown): string | boolean {
	if (def.type === "toggle") {
		return typeof raw === "boolean" ? raw : def.default;
	}
	const s = sanitizeOptionValue(raw);
	if (s && def.choices?.some((c) => c.value === s)) return s;
	return def.default;
}

/** Manifest defaults overlaid by saved values. Only declared options. */
export function resolveSkinOptionValues(
	defs: readonly SkinOptionDef[],
	saved: SkinOptionValues | null | undefined,
): SkinOptionValues {
	const out: SkinOptionValues = {};
	for (const def of defs) {
		out[def.id] = coerceValue(def, saved?.[def.id]);
	}
	return out;
}

/**
 * Validate a write payload against a skin's declared options. Returns the
 * sanitised map, or an error message.
 */
export function validateSkinOptionValues(
	defs: readonly SkinOptionDef[],
	input: unknown,
): { ok: true; values: SkinOptionValues } | { ok: false; error: string } {
	if (input === null || input === undefined) return { ok: true, values: {} };
	if (typeof input !== "object" || Array.isArray(input)) {
		return { ok: false, error: "values must be an object of option id → value." };
	}
	const allowed = new Map(defs.map((d) => [d.id, d]));
	const values: SkinOptionValues = {};
	for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
		const def = allowed.get(k);
		if (!def) return { ok: false, error: `Unknown option "${k}".` };
		if (v === "" || v === null) continue;
		if (def.type === "toggle") {
			if (typeof v !== "boolean") {
				return { ok: false, error: `Option "${def.id}" must be true or false.` };
			}
			values[def.id] = v;
			continue;
		}
		const s = sanitizeOptionValue(v);
		if (!s || !def.choices?.some((c) => c.value === s)) {
			return { ok: false, error: `Option "${def.id}" is not one of its choices.` };
		}
		values[def.id] = s;
	}
	return { ok: true, values };
}

function cssTokenValue(value: string | boolean): string | null {
	if (typeof value === "boolean") return value ? "true" : "false";
	const s = sanitizeOptionValue(value);
	if (!s) return null;
	if (CSS_IDENT_VALUE.test(s)) return s;
	// Quoted string: sanitiser already banned quotes, backslash and `}`.
	return `"${s}"`;
}

/**
 * Scoped option-token block, or "" when the skin has no token-bound options.
 * Always emits resolved values (including defaults) so the skin CSS can read
 * them without baking defaults into the stylesheet.
 */
export function buildSkinOptionCss(
	skinId: string,
	defs: readonly SkinOptionDef[],
	values: SkinOptionValues,
): string {
	if (!SKIN_ID_PATTERN.test(skinId)) return "";
	const decls: string[] = [];
	for (const def of defs) {
		if (!def.token) continue;
		const raw = values[def.id];
		if (raw === undefined) continue;
		const v = cssTokenValue(raw);
		if (!v) continue;
		decls.push(`${def.token}:${v}`);
	}
	if (decls.length === 0) return "";
	return `html[data-skin="${skinId}"]{${decls.join(";")}}`;
}

/** `data-*` attributes to set on `<html>` from resolved option values. */
export function optionHtmlAttrsFrom(
	defs: readonly SkinOptionDef[],
	values: SkinOptionValues,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const def of defs) {
		if (!def.attr) continue;
		const raw = values[def.id];
		if (raw === undefined) continue;
		if (typeof raw === "boolean") {
			out[def.attr] = raw ? "true" : "false";
			continue;
		}
		const s = sanitizeOptionValue(raw);
		if (!s) continue;
		out[def.attr] = s;
	}
	return out;
}

/**
 * HTML `data-*` attributes for a resolved skin. Templates may spread this
 * onto `<html>`; `SkinHead` also sets any that are missing.
 */
export function skinOptionHtmlAttrs(
	skin: { optionAttrs?: Record<string, string> } | null | undefined,
): Record<string, string> {
	return skin?.optionAttrs ?? {};
}
