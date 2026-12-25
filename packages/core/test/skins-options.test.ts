/**
 * Manifest-driven skin options: validation (injection-safe), persistence
 * parse/reset, CSS token emission, and HTML data-* attribute resolution.
 */

import { describe, expect, it } from "bun:test";
import * as draft from "../../../docs/specs/tools/check-skin.mjs";
import {
	buildSkinOptionCss,
	optionHtmlAttrsFrom,
	parseSkinOptionsSetting,
	resolveSkinOptionValues,
	sanitizeOptionValue,
	skinOptionHtmlAttrs,
	validateManifestOptionFields,
	validateSkinOptionValues,
} from "../src/astro/skin-options";
import { checkSkinSource, validateManifest } from "../src/skins/validate";

function fixtureManifest(sidecar: Record<string, unknown> = {}) {
	return {
		id: "fixture",
		name: "Fixture",
		version: "0.1.0",
		core: ">=0.5.0 <0.7.0",
		tokenContract: 1,
		colorScheme: "light",
		swatch: ["#ffffff", "#111111", "#ff0000"],
		css: "skin.css",
		...sidecar,
	};
}

function tokenBlock(id = "fixture") {
	return `html[data-skin="${id}"]{--bg:initial;--bg-2:initial;--bg-3:initial;--surface:initial;--surface-2:initial;--text:initial;--text-mid:initial;--text-muted:initial;--accent:initial;--accent-on:initial;--gold:initial;--gold-light:initial;--gold-dim:initial;--ember:initial;--ember-bg:initial;--success:initial;--success-bg:initial;--border:initial;--border-mid:initial;--border-strong:initial;--font-sans:initial;--font-display:initial;--font-mono:initial;--radius:initial;--radius-lg:initial;--wide:initial;--narrow:initial}`;
}

const headerLayout = {
	id: "headerLayout",
	label: "Header layout",
	type: "select" as const,
	attr: "data-header-layout",
	token: "--header-layout",
	default: "split",
	group: "Layout",
	choices: [
		{ value: "split", label: "Split" },
		{ value: "stacked", label: "Stacked" },
	],
};

const stickyHeader = {
	id: "stickyHeader",
	label: "Sticky header",
	type: "toggle" as const,
	attr: "data-sticky-header",
	token: "--sticky-header",
	default: false,
	group: "Layout",
};

describe("sanitizeOptionValue", () => {
	it("accepts short ident-like values", () => {
		expect(sanitizeOptionValue("split")).toBe("split");
		expect(sanitizeOptionValue("full-width")).toBe("full-width");
		expect(sanitizeOptionValue("side by side")).toBe("side by side");
	});

	it("rejects HTML and CSS injection", () => {
		expect(sanitizeOptionValue("</style><script>")).toBeNull();
		expect(sanitizeOptionValue("a;color:red")).toBeNull();
		expect(sanitizeOptionValue("x{foo}")).toBeNull();
		expect(sanitizeOptionValue('foo"onclick')).toBeNull();
		expect(sanitizeOptionValue("a>b")).toBeNull();
		expect(sanitizeOptionValue("a<b")).toBeNull();
		expect(sanitizeOptionValue("a\\b")).toBeNull();
	});
});

describe("manifest options", () => {
	it("omitting options stays valid (existing skins)", () => {
		expect(validateManifest(fixtureManifest())).toEqual([]);
		expect(draft.validateManifest(fixtureManifest())).toEqual([]);
		expect(checkSkinSource(fixtureManifest(), tokenBlock()).errors).toEqual([]);
	});

	it("accepts a select and a toggle with attr and token", () => {
		const m = fixtureManifest({ options: [headerLayout, stickyHeader] });
		expect(validateManifest(m)).toEqual([]);
		expect(draft.validateManifest(m)).toEqual([]);
		expect(checkSkinSource(m, tokenBlock()).errors).toEqual([]);
	});

	it("core and check-skin.mjs report the same errors for a bad options block", () => {
		const m = fixtureManifest({
			options: [
				{
					id: "bad",
					label: "Bad",
					type: "select",
					default: "x",
					choices: [{ value: "a;color:red", label: "Nope" }],
				},
			],
		});
		expect(validateManifest(m)).toEqual(draft.validateManifest(m));
		expect(validateManifest(m).some((e) => /bad value|safe value|choice/.test(e))).toBe(true);
	});

	it("rejects injection in attr, token, id, and choice values", () => {
		expect(
			validateManifestOptionFields({
				options: [
					{
						id: "headerLayout",
						label: "H",
						type: "select",
						attr: "onclick",
						default: "a",
						choices: [{ value: "a", label: "A" }],
					},
				],
			}).some((e) => /attr/.test(e)),
		).toBe(true);
		expect(
			validateManifestOptionFields({
				options: [
					{
						id: "headerLayout",
						label: "H",
						type: "select",
						token: "--x;color",
						default: "a",
						choices: [{ value: "a", label: "A" }],
					},
				],
			}).some((e) => /token/.test(e)),
		).toBe(true);
		expect(
			validateManifestOptionFields({
				options: [
					{
						id: "a b",
						label: "H",
						type: "select",
						default: "a",
						choices: [{ value: "a", label: "A" }],
					},
				],
			}).some((e) => /bad id/.test(e)),
		).toBe(true);
		expect(
			validateManifestOptionFields({
				options: [
					{
						id: "headerLayout",
						label: "H",
						type: "select",
						default: "ok",
						choices: [{ value: "ok<script>", label: "A" }],
					},
				],
			}).some((e) => /bad value/.test(e)),
		).toBe(true);
	});

	it("rejects a select without choices, a toggle with choices, and a default off the list", () => {
		expect(
			validateManifest(
				fixtureManifest({
					options: [{ id: "h", label: "H", type: "select", default: "a" }],
				}),
			).some((e) => /choices are required/.test(e)),
		).toBe(true);
		expect(
			validateManifest(
				fixtureManifest({
					options: [
						{
							id: "t",
							label: "T",
							type: "toggle",
							default: true,
							choices: [{ value: "a", label: "A" }],
						},
					],
				}),
			).some((e) => /must not be set for type "toggle"/.test(e)),
		).toBe(true);
		expect(
			validateManifest(
				fixtureManifest({
					options: [
						{
							id: "h",
							label: "H",
							type: "select",
							default: "nope",
							choices: [{ value: "a", label: "A" }],
						},
					],
				}),
			).some((e) => /must match a choice/.test(e)),
		).toBe(true);
		expect(
			validateManifest(
				fixtureManifest({
					options: [{ id: "t", label: "T", type: "toggle", default: "yes" }],
				}),
			).some((e) => /boolean/.test(e)),
		).toBe(true);
	});

	it("rejects duplicate ids, attrs and tokens", () => {
		const choice = { value: "a", label: "A" };
		expect(
			validateManifest(
				fixtureManifest({
					options: [
						{ id: "h", label: "One", type: "select", default: "a", choices: [choice] },
						{ id: "h", label: "Two", type: "select", default: "a", choices: [choice] },
					],
				}),
			).some((e) => /duplicated/.test(e)),
		).toBe(true);
		expect(
			validateManifest(
				fixtureManifest({
					options: [
						{
							id: "a",
							label: "A",
							type: "select",
							attr: "data-x",
							default: "a",
							choices: [choice],
						},
						{
							id: "b",
							label: "B",
							type: "select",
							attr: "data-x",
							default: "a",
							choices: [choice],
						},
					],
				}),
			).some((e) => /attr "data-x" is duplicated/.test(e)),
		).toBe(true);
		const dupToken = fixtureManifest({
			options: [
				{
					id: "a",
					label: "A",
					type: "select",
					token: "--x",
					default: "a",
					choices: [choice],
				},
				{
					id: "b",
					label: "B",
					type: "select",
					token: "--x",
					default: "a",
					choices: [choice],
				},
			],
		});
		expect(validateManifest(dupToken)).toEqual(draft.validateManifest(dupToken));
		expect(validateManifest(dupToken).some((e) => /token "--x" is duplicated/.test(e))).toBe(true);
	});

	it("rejects whitespace-padded ids and the reserved data-skin attr", () => {
		const choice = { value: "a", label: "A" };
		const padded = fixtureManifest({
			options: [
				{ id: " headerLayout ", label: "H", type: "select", default: "a", choices: [choice] },
			],
		});
		expect(validateManifest(padded)).toEqual(draft.validateManifest(padded));
		expect(validateManifest(padded).some((e) => /bad id/.test(e))).toBe(true);
		expect(
			validateManifest(
				fixtureManifest({
					options: [
						{
							id: "h",
							label: "H",
							type: "select",
							attr: "data-skin",
							default: "a",
							choices: [choice],
						},
					],
				}),
			).some((e) => /reserved/.test(e)),
		).toBe(true);
		expect(
			draft.validateManifest(
				fixtureManifest({
					options: [
						{
							id: "h",
							label: "H",
							type: "select",
							attr: "data-skin",
							default: "a",
							choices: [choice],
						},
					],
				}),
			),
		).toEqual(
			validateManifest(
				fixtureManifest({
					options: [
						{
							id: "h",
							label: "H",
							type: "select",
							attr: "data-skin",
							default: "a",
							choices: [choice],
						},
					],
				}),
			),
		);
	});
});

describe("persistence and resolve", () => {
	const defs = [headerLayout, stickyHeader];

	it("overlays saved values on defaults and ignores unknown ids", () => {
		expect(resolveSkinOptionValues(defs, undefined)).toEqual({
			headerLayout: "split",
			stickyHeader: false,
		});
		expect(
			resolveSkinOptionValues(defs, { headerLayout: "stacked", stickyHeader: true, nope: "x" }),
		).toEqual({
			headerLayout: "stacked",
			stickyHeader: true,
		});
	});

	it("drops a select value that is not a choice", () => {
		expect(resolveSkinOptionValues(defs, { headerLayout: "hacked" })).toEqual({
			headerLayout: "split",
			stickyHeader: false,
		});
	});

	it("parses the storefrontSkinOptions map and drops unsafe keys", () => {
		expect(
			parseSkinOptionsSetting({
				calm: { headerLayout: "stacked", "a;b": "x", bad: "</style>" },
				"../x": { headerLayout: "split" },
				bold: { stickyHeader: true },
			}),
		).toEqual({
			calm: { headerLayout: "stacked" },
			bold: { stickyHeader: true },
		});
		expect(parseSkinOptionsSetting(null)).toEqual({});
		expect(parseSkinOptionsSetting("nope")).toEqual({});
	});

	it("validateSkinOptionValues accepts declared values and refuses the rest", () => {
		expect(validateSkinOptionValues(defs, { headerLayout: "stacked" })).toEqual({
			ok: true,
			values: { headerLayout: "stacked" },
		});
		expect(validateSkinOptionValues(defs, { headerLayout: "nope" }).ok).toBe(false);
		expect(validateSkinOptionValues(defs, { unknown: "a" }).ok).toBe(false);
		expect(validateSkinOptionValues(defs, { stickyHeader: "yes" }).ok).toBe(false);
		expect(validateSkinOptionValues(defs, { stickyHeader: true })).toEqual({
			ok: true,
			values: { stickyHeader: true },
		});
	});
});

describe("CSS tokens and HTML attributes", () => {
	const defs = [headerLayout, stickyHeader];

	it("emits a scoped token block from resolved values", () => {
		const css = buildSkinOptionCss("calm", defs, {
			headerLayout: "stacked",
			stickyHeader: true,
		});
		expect(css).toBe('html[data-skin="calm"]{--header-layout:stacked;--sticky-header:true}');
		expect(css).not.toMatch(/[<>]|url\(|var\(/);
	});

	it("refuses a bad skin id and skips options without a token", () => {
		expect(buildSkinOptionCss("../x", defs, { headerLayout: "split" })).toBe("");
		expect(
			buildSkinOptionCss("calm", [{ ...headerLayout, token: undefined }], {
				headerLayout: "stacked",
			}),
		).toBe("");
	});

	it("quotes values that are not CSS idents", () => {
		const css = buildSkinOptionCss(
			"calm",
			[
				{
					...headerLayout,
					default: "side by side",
					choices: [
						{ value: "side by side", label: "Side" },
						{ value: "split", label: "Split" },
					],
				},
			],
			{ headerLayout: "side by side" },
		);
		expect(css).toBe('html[data-skin="calm"]{--header-layout:"side by side"}');
	});

	it("resolves data-* attributes and the SkinHead helper", () => {
		const values = { headerLayout: "stacked", stickyHeader: true };
		const attrs = optionHtmlAttrsFrom(defs, values);
		expect(attrs).toEqual({
			"data-header-layout": "stacked",
			"data-sticky-header": "true",
		});
		expect(skinOptionHtmlAttrs({ optionAttrs: attrs })).toEqual(attrs);
		expect(skinOptionHtmlAttrs(null)).toEqual({});
	});
});
