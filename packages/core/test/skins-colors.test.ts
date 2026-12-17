/**
 * Colour token sanitiser, v2 sidecar paste-in, scheme resolve, and the
 * scoped override CSS the storefront emits.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as draft from "../../../docs/specs/tools/check-skin.mjs";
import {
	buildSkinColorCss,
	contrastRatio,
	contrastWarnings,
	defaultScheme,
	parseColorSelection,
	resolveColorValues,
	sanitizeCssColor,
	tokenRole,
} from "../src/astro/skin-colors";
import { checkSkinSource, validateManifest } from "../src/skins/validate";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(here, "../../..");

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

describe("sanitizeCssColor", () => {
	it("accepts hex, rgb() and hsl() (comma or space, optional alpha)", () => {
		expect(sanitizeCssColor("#ffb020")).toBe("#ffb020");
		expect(sanitizeCssColor("#ABC")).toBe("#abc");
		expect(sanitizeCssColor("#11223344")).toBe("#11223344");
		expect(sanitizeCssColor("rgba(18, 18, 24, 0.09)")).toBe("rgba(18, 18, 24, 0.09)");
		expect(sanitizeCssColor("rgb(18 18 24 / 9%)")).toBe("rgb(18 18 24 / 9%)");
		expect(sanitizeCssColor("hsl(40deg, 100%, 50%)")).toBe("hsl(40deg, 100%, 50%)");
	});

	it("rejects injection and anything that is not a colour", () => {
		expect(sanitizeCssColor("url(https://evil)")).toBeNull();
		expect(sanitizeCssColor("var(--bg)")).toBeNull();
		expect(sanitizeCssColor("calc(1px)")).toBeNull();
		expect(sanitizeCssColor("red")).toBeNull();
		expect(sanitizeCssColor("</style><script>")).toBeNull();
		expect(sanitizeCssColor("expression(alert(1))")).toBeNull();
		expect(sanitizeCssColor("#ffb020;color:red")).toBeNull();
		expect(sanitizeCssColor("rgb(0,0,0)/*x*/")).toBeNull();
	});
});

describe("v2 sidecar paste-in", () => {
	for (const id of ["calm", "bold", "precision"] as const) {
		it(`${id} manifest (v2 schemes.json shape) validates`, () => {
			const m = JSON.parse(
				readFileSync(join(repo, "docs/specs/skins", id, "dashcommerce-skin.json"), "utf8"),
			);
			expect(m.schemes[0].id).toBe("default");
			expect(m.colors[0]).toEqual(
				expect.objectContaining({ token: expect.stringMatching(/^--/), label: expect.any(String) }),
			);
			expect("role" in m.colors[0]).toBe(false);
			expect(validateManifest(m)).toEqual([]);
			expect(draft.validateManifest(m)).toEqual([]);
			const css = readFileSync(join(repo, "docs/specs/skins", id, m.css || "skin.css"), "utf8");
			expect(checkSkinSource(m, css).errors).toEqual([]);
		});
	}

	it("accepts one-letter tokens used by bold-v2 (--y, --k)", () => {
		const colors = [
			{ token: "--y", label: "Highlight", default: "#ffe14d" },
			{ token: "--k", label: "Ink", default: "#111111" },
		];
		expect(
			validateManifest(
				fixtureManifest({
					colors,
					schemes: [
						{ id: "default", name: "Bold", values: { "--y": "#ffe14d", "--k": "#111111" } },
					],
				}),
			),
		).toEqual([]);
	});

	it("a sidecar with only token/label/default pastes onto an old manifest", () => {
		const sidecar = JSON.parse(
			readFileSync(join(repo, "docs/specs/skins/calm/dashcommerce-skin.json"), "utf8"),
		) as { colors: unknown; schemes: unknown };
		const m = fixtureManifest({ colors: sidecar.colors, schemes: sidecar.schemes });
		expect(validateManifest(m)).toEqual([]);
		expect(checkSkinSource(m, tokenBlock()).errors).toEqual([]);
	});

	it("still accepts skins that omit colors and schemes", () => {
		expect(validateManifest(fixtureManifest())).toEqual([]);
		expect(checkSkinSource(fixtureManifest(), tokenBlock()).errors).toEqual([]);
	});

	it("rejects schemes without colors, unknown tokens, and unsafe values", () => {
		expect(
			validateManifest(fixtureManifest({ schemes: [{ id: "default", name: "X", values: {} }] })),
		).toContain("manifest: schemes requires colors");
		const colors = [{ token: "--bg", label: "Background", default: "#ffffff" }];
		expect(
			validateManifest(
				fixtureManifest({
					colors,
					schemes: [{ id: "default", name: "X", values: { "--bg": "#fff", "--nope": "#000000" } }],
				}),
			).some((e: string) => /not in colors/.test(e)),
		).toBe(true);
		expect(
			validateManifest(
				fixtureManifest({
					colors,
					schemes: [{ id: "default", name: "X", values: { "--bg": "url(https://x)" } }],
				}),
			).some((e: string) => /hex, rgb/.test(e)),
		).toBe(true);
	});
});

describe("resolve and emit", () => {
	const calm = JSON.parse(
		readFileSync(join(repo, "docs/specs/skins/calm/dashcommerce-skin.json"), "utf8"),
	) as {
		id: string;
		colors: Array<{ token: string; label: string; default?: string }>;
		schemes: Array<{ id: string; name: string; values: Record<string, string> }>;
	};

	it("emits nothing for scheme default with no overrides", () => {
		expect(
			buildSkinColorCss(calm.id, calm.colors, calm.schemes, {
				skinId: "calm",
				schemeId: "default",
				overrides: {},
			}),
		).toBe("");
		expect(buildSkinColorCss(calm.id, calm.colors, calm.schemes, null)).toBe("");
	});

	it("emits a scoped block when a named scheme or override differs", () => {
		const css = buildSkinColorCss(calm.id, calm.colors, calm.schemes, {
			skinId: "calm",
			schemeId: "linen-sage",
			overrides: {},
		});
		expect(css.startsWith('html[data-skin="calm"]{')).toBe(true);
		expect(css).toContain("--brand:#7a9a4a");
		expect(css).not.toMatch(/url\(|var\(|<|>/);
		const overridden = buildSkinColorCss(calm.id, calm.colors, calm.schemes, {
			skinId: "calm",
			schemeId: "default",
			overrides: { "--brand": "#112233" },
		});
		expect(overridden).toContain("--brand:#112233");
	});

	it("ignores a selection for a different skin", () => {
		expect(
			buildSkinColorCss(calm.id, calm.colors, calm.schemes, {
				skinId: "bold",
				schemeId: "linen-sage",
				overrides: {},
			}),
		).toBe("");
	});

	it("a fonts-only selection on a skin without colour tokens emits the font block", () => {
		expect(
			buildSkinColorCss("noco", [], [], {
				skinId: "noco",
				schemeId: "",
				overrides: {},
				fonts: { heading: "Lato" },
			}),
		).toBe('html[data-skin="noco"]{--font-display:"Lato",ui-sans-serif, system-ui, sans-serif}');
	});

	it("fonts on the default scheme still emit, without colour tokens", () => {
		const css = buildSkinColorCss(calm.id, calm.colors, calm.schemes, {
			skinId: "calm",
			schemeId: "default",
			overrides: {},
			fonts: { body: "Lato" },
		});
		expect(css).toBe(
			'html[data-skin="calm"]{--font-sans:"Lato",ui-sans-serif, system-ui, sans-serif}',
		);
	});

	it("parseColorSelection keeps listed fonts and drops the rest", () => {
		expect(
			parseColorSelection({
				skinId: "calm",
				schemeId: "",
				overrides: {},
				fonts: { heading: "Gone Font", body: "Lato" },
			})?.fonts,
		).toEqual({ body: "Lato" });
		const plain = parseColorSelection({ skinId: "calm", schemeId: "", overrides: {} });
		expect(plain && "fonts" in plain).toBe(false);
	});

	it("fonts for another skin are ignored", () => {
		expect(
			buildSkinColorCss(calm.id, calm.colors, calm.schemes, {
				skinId: "bold",
				schemeId: "",
				overrides: {},
				fonts: { heading: "Lato" },
			}),
		).toBe("");
	});

	it("drops unsafe overrides", () => {
		const values = resolveColorValues(calm.colors, calm.schemes, {
			skinId: "calm",
			schemeId: "default",
			overrides: { "--brand": "url(x)", "--accent": "#abcdef" },
		});
		expect(values["--brand"]).toBe("#ffb020");
		expect(values["--accent"]).toBe("#abcdef");
	});

	it("parseColorSelection drops bad tokens and colours", () => {
		expect(parseColorSelection({ skinId: "calm", schemeId: "default", overrides: {} })).toEqual({
			skinId: "calm",
			schemeId: "default",
			overrides: {},
		});
		expect(
			parseColorSelection({
				skinId: "calm",
				schemeId: "default",
				overrides: { "--brand": "#fff", "color:red": "#000", "--accent": "var(--x)" },
			})?.overrides,
		).toEqual({ "--brand": "#fff" });
		expect(parseColorSelection({ skinId: "../x" })).toBeNull();
	});
});

describe("contrast", () => {
	it("infers roles from v2 token names when role is omitted", () => {
		expect(tokenRole({ token: "--bg", label: "Background", default: "#fff" })).toBe("background");
		expect(tokenRole({ token: "--button-text", label: "Button text", default: "#fff" })).toBe(
			"button-text",
		);
		expect(
			defaultScheme([
				{ id: "linen-sage", name: "X", values: {} },
				{ id: "default", name: "D", values: {} },
			])?.id,
		).toBe("default");
	});

	it("warns when text fails AA on background", () => {
		const colors = [
			{ token: "--bg", label: "Background", default: "#ffffff" },
			{ token: "--text", label: "Text", default: "#eeeeee" },
			{ token: "--button-text", label: "Button text", default: "#ffffff" },
			{ token: "--button-bg", label: "Button background", default: "#ffffff" },
		];
		const values = {
			"--bg": "#ffffff",
			"--text": "#eeeeee",
			"--button-text": "#ffffff",
			"--button-bg": "#ffffff",
		};
		const w = contrastWarnings(colors, values);
		expect(w.some((x) => x.tokenA === "--text" && x.tokenB === "--bg")).toBe(true);
		expect(w.some((x) => x.tokenA === "--button-text" && x.tokenB === "--button-bg")).toBe(true);
		expect(contrastRatio("#121218", "#ffffff") ?? 0).toBeGreaterThan(4.5);
	});
});
