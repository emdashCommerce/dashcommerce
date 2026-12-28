/**
 * Core's skin validator: the rules of docs/specs/tools/check-skin.mjs over
 * strings (ported from check-skin.test.ts), plus the upload rules: postcss
 * parse and re-serialise, and a hash of the served text.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// The draft checker the port must agree with.
import * as draft from "../../../docs/specs/tools/check-skin.mjs";
import {
	FONTS_PATTERN,
	FONTS_PATTERN_SOURCE,
	MERCHANT_CONTENT_CLASSES,
	REQUIRED_TOKENS,
	checkSkinSource,
	coreClasses,
	reserializeCss,
	siblingEscapesRoot,
	skinHash,
	validateSkin,
	walk,
} from "../src/skins/validate";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(here, "../../..");
const skinsRoot = join(repo, "docs/specs/skins");

function tokenBlock(id: string) {
	return `html[data-skin="${id}"]{${REQUIRED_TOKENS.map((t) => `${t}:initial`).join(";")}}`;
}

function manifest(overrides: Record<string, unknown> = {}, id = "fixture") {
	return {
		id,
		name: "Fixture",
		version: "0.1.0",
		core: ">=0.5.0 <0.7.0",
		tokenContract: 1,
		colorScheme: "light",
		swatch: ["#ffffff", "#111111", "#ff0000"],
		css: "skin.css",
		...overrides,
	};
}

function check(css: string, overrides: Record<string, unknown> = {}) {
	return checkSkinSource(manifest(overrides), css, core);
}

const core = new Set(["dc-product-card", "dc-cart-drawer"]);

function readSkin(id: string) {
	const m = JSON.parse(readFileSync(join(skinsRoot, id, "dashcommerce-skin.json"), "utf8"));
	const css = readFileSync(join(skinsRoot, id, m.css || "skin.css"), "utf8");
	return { manifest: m, css };
}

describe("reference skins", () => {
	for (const id of ["calm", "bold", "precision"]) {
		it(`${id} passes with core's generated class list`, async () => {
			const { manifest: m, css } = readSkin(id);
			expect(checkSkinSource(m, css, coreClasses()).errors).toEqual([]);
			const r = await validateSkin({ manifest: m, css });
			expect(r.errors).toEqual([]);
			expect(r.ok).toBe(true);
			expect(r.hash).toMatch(/^[0-9a-f]{16}$/);
		});

		it(`${id}: same errors and warnings as check-skin.mjs`, () => {
			const { manifest: m, css } = readSkin(id);
			const theirs = draft.checkSkin(join(skinsRoot, id), draft.coreClasses(repo));
			const ours = checkSkinSource(m, css, coreClasses());
			expect(ours.errors).toEqual(theirs.errors);
			expect(ours.warnings).toEqual(theirs.warnings);
			expect(ours.rules).toBe(theirs.rules);
		});
	}

	it("the generated core class list matches check-skin.mjs's scan", () => {
		expect([...coreClasses()].sort()).toEqual([...draft.coreClasses(repo)].sort());
	});
});

describe("fonts pattern", () => {
	it("accepts the three reference font queries", () => {
		expect(
			FONTS_PATTERN.test(
				"family=Inter:wght@400;500;600;700&family=Nunito+Sans:opsz,wght@6..12,300;6..12,400;6..12,600",
			),
		).toBe(true);
		expect(FONTS_PATTERN.test("family=Archivo:wdth,wght@62..125,400..900")).toBe(true);
	});

	it("matches the skin schema and check-skin.mjs", () => {
		const schema = JSON.parse(
			readFileSync(join(repo, "docs/specs/schemas/dashcommerce-skin.schema.json"), "utf8"),
		);
		expect(schema.properties.fonts.pattern).toBe(FONTS_PATTERN_SOURCE);
		expect(draft.FONTS_PATTERN_SOURCE).toBe(FONTS_PATTERN_SOURCE);
		expect([...draft.REQUIRED_TOKENS]).toEqual([...REQUIRED_TOKENS]);
		expect([...draft.MERCHANT_CONTENT_CLASSES]).toEqual([...MERCHANT_CONTENT_CLASSES]);
	});

	it("rejects extra query parameters and quote injection", () => {
		expect(FONTS_PATTERN.test('family=Inter&display=swap"')).toBe(false);
		expect(FONTS_PATTERN.test('family=Inter:wght@400"><script>')).toBe(false);
		expect(FONTS_PATTERN.test("family=Inter&family=Foo&family=Bar&family=Baz")).toBe(false);
		expect(FONTS_PATTERN.test("family=")).toBe(false);
	});
});

describe("CSS comment and string parsing", () => {
	it("does not treat comments inside strings as comments", () => {
		const r = check(`${tokenBlock("fixture")}a{content:"/*"} body{display:none} b{content:"*/"}`);
		expect(r.errors.some((e) => /not scoped|display:none|hides/i.test(e))).toBe(true);
	});

	it("keeps rules after a string that contains comment delimiters", () => {
		const r = check(`html[data-skin="fixture"] a{content:"/*"} ${tokenBlock("fixture")}`);
		expect(r.errors.filter((e) => e.startsWith("required tokens"))).toEqual([]);
	});

	it("does not desynchronise on escaped quotes", () => {
		const r = check(
			`${tokenBlock("fixture")}html[data-skin="fixture"] a{content:"foo\\"bar"} body{display:none}`,
		);
		expect(r.errors.some((e) => /not scoped|display:none|hides/i.test(e))).toBe(true);
	});

	it("rejects unterminated strings in selectors without hanging", () => {
		const start = Date.now();
		const r = check(`${tokenBlock("fixture")}a[x="oops{color:red;display:none}`);
		expect(Date.now() - start).toBeLessThan(1000);
		expect(r.errors.some((e) => /unterminated string/i.test(e))).toBe(true);
	});
});

describe("banned functions and at-rules", () => {
	const cases: Array<[string, string, RegExp]> = [
		[
			"URL() case-insensitively",
			`html[data-skin="fixture"] a{background:URL(https://evil/x.png)}`,
			/url\(\)/i,
		],
		[
			"url() with CSS hex escapes",
			`html[data-skin="fixture"] a{background:u\\72l(https://evil/x.png)}`,
			/url\(\)/i,
		],
		[
			"url() whose argument contains a quote",
			`html[data-skin="fixture"] a{background:url("https://evil/a'b.png")}`,
			/url\(\)|not allowed/i,
		],
		[
			"image-set()",
			`html[data-skin="fixture"] a{background:image-set("https://evil/x.png")}`,
			/image-set/i,
		],
	];
	for (const [name, rule, pattern] of cases) {
		it(`rejects ${name}`, () => {
			expect(check(`${tokenBlock("fixture")}${rule}`).errors.some((e) => pattern.test(e))).toBe(
				true,
			);
		});
	}

	it("allows a small data: URI", () => {
		const r = check(
			`${tokenBlock("fixture")}html[data-skin="fixture"] a{background:url("data:image/svg+xml,%3Csvg%3E%3C/svg%3E")}`,
		);
		expect(r.errors).toEqual([]);
	});

	for (const [at, css] of [
		["@import", `@import url("https://evil/x.css");${tokenBlock("fixture")}`],
		["@font-face", `@font-face{font-family:x;src:local(x)}${tokenBlock("fixture")}`],
		["@namespace", `@namespace url(http://www.w3.org/1999/xhtml);${tokenBlock("fixture")}`],
		["@charset", `@charset "utf-8";${tokenBlock("fixture")}`],
	] as const) {
		it(`rejects ${at}`, () => {
			expect(check(css).errors.some((e) => e.includes(at))).toBe(true);
		});
	}

	it("rejects </style> breakout sequences", () => {
		expect(
			check(`${tokenBlock("fixture")}</style><script>alert(1)</script>`).errors.some((e) =>
				/<\/style>/i.test(e),
			),
		).toBe(true);
	});

	it("rejects </style> written with CSS hex escapes", () => {
		expect(
			check(`${tokenBlock("fixture")}\\3c/style><script>alert(1)</script>`).errors.some((e) =>
				/<\/style>/i.test(e),
			),
		).toBe(true);
	});
});

describe("selector scoping", () => {
	it("rejects unscoped selectors", () => {
		expect(
			check(`${tokenBlock("fixture")}:root{--bg:red}`).errors.some((e) => /not scoped/.test(e)),
		).toBe(true);
	});

	it("rejects ~ and + sibling combinators on the skin root", () => {
		for (const sel of ['html[data-skin="fixture"] ~ body', 'html[data-skin="fixture"]+body']) {
			expect(
				check(`${tokenBlock("fixture")}${sel}{color:red}`).errors.some((e) =>
					/sibling combinator/i.test(e),
				),
			).toBe(true);
		}
	});

	it("allows descendant + combinators", () => {
		expect(
			siblingEscapesRoot('html[data-skin="fixture"] .a + .b', 'html[data-skin="fixture"]'),
		).toBe(false);
	});

	it("rejects native CSS nesting inside the skin root", () => {
		const inner = REQUIRED_TOKENS.map((t) => `${t}:initial`).join(";");
		expect(
			check(`html[data-skin="fixture"]{${inner};body{display:none}}`).errors.some((e) =>
				/nesting/i.test(e),
			),
		).toBe(true);
	});

	it("requires every token on the root", () => {
		expect(
			check('html[data-skin="fixture"]{--bg:red}').errors.some((e) => /required tokens/.test(e)),
		).toBe(true);
	});
});

describe("core component hiding", () => {
	for (const decl of ["opacity:0", "height:0", "pointer-events:none", "display:none"]) {
		it(`rejects ${decl} on a core component`, () => {
			const r = check(
				`${tokenBlock("fixture")}html[data-skin="fixture"] .dc-product-card{${decl}}`,
			);
			expect(r.errors.some((e) => /hides or reorders a core component/i.test(e))).toBe(true);
		});
	}

	it("warns rather than errors when a template class is hidden", () => {
		const r = check(
			`${tokenBlock("fixture")}html[data-skin="fixture"] .tpl-art{pointer-events:none}`,
		);
		expect(r.errors).toEqual([]);
		expect(r.warnings.some((w) => /template/i.test(w))).toBe(true);
	});
});

describe("merchant hero media", () => {
	for (const cls of MERCHANT_CONTENT_CLASSES) {
		it(`rejects hiding .${cls}`, () => {
			const r = check(
				`${tokenBlock("fixture")}html[data-skin="fixture"] .hero-slide .${cls}{display:none}`,
			);
			expect(r.errors.some((e) => /merchant's hero media/.test(e))).toBe(true);
		});
	}

	it("allows restyling the media", () => {
		const r = check(
			`${tokenBlock("fixture")}html[data-skin="fixture"] .hero-visual-photo{border-radius:12px;object-fit:cover}`,
		);
		expect(r.errors).toEqual([]);
	});
});

describe("manifest", () => {
	it("rejects ../ and absolute css paths without checking the CSS", () => {
		for (const css of ["../secret.css", "/tmp/evil.css", "../stolen.css"]) {
			const r = check("", { css });
			expect(r.errors.some((e) => /css must be a file/i.test(e))).toBe(true);
			expect(r.errors.some((e) => /required tokens/i.test(e))).toBe(false);
		}
	});

	it("rejects fonts injection, unknown fields and a bad tokenContract", () => {
		expect(
			check(tokenBlock("fixture"), { fonts: 'family=Inter&display=swap"' }).errors.some((e) =>
				/fonts/i.test(e),
			),
		).toBe(true);
		expect(
			check(tokenBlock("fixture"), { extra: true }).errors.some((e) => /unknown field/i.test(e)),
		).toBe(true);
		expect(
			check(tokenBlock("fixture"), { tokenContract: 2 }).errors.some((e) =>
				/tokenContract/i.test(e),
			),
		).toBe(true);
	});

	it("accepts a valid fonts query", () => {
		expect(check(tokenBlock("fixture"), { fonts: "family=Inter:wght@400;700" }).errors).toEqual([]);
	});

	it("accepts a v2 colours sidecar pasted onto the manifest", () => {
		expect(
			check(tokenBlock("fixture"), {
				colors: [{ token: "--bg", label: "Background", default: "#ffffff" }],
				schemes: [
					{ id: "default", name: "Original", values: { "--bg": "#ffffff" } },
					{ id: "ink", name: "Ink", values: { "--bg": "#111111" } },
				],
			}).errors,
		).toEqual([]);
	});

	it("accepts optional options and rejects an injected choice value", () => {
		expect(
			check(tokenBlock("fixture"), {
				options: [
					{
						id: "headerLayout",
						label: "Header layout",
						type: "select",
						attr: "data-header-layout",
						token: "--header-layout",
						default: "split",
						choices: [
							{ value: "split", label: "Split" },
							{ value: "stacked", label: "Stacked" },
						],
					},
				],
			}).errors,
		).toEqual([]);
		expect(
			check(tokenBlock("fixture"), {
				options: [
					{
						id: "headerLayout",
						label: "Header layout",
						type: "select",
						default: "a",
						choices: [{ value: "a</style>", label: "A" }],
					},
				],
			}).errors.some((e) => /bad value/.test(e)),
		).toBe(true);
	});

	it("rejects a manifest that is not an object", () => {
		expect(checkSkinSource([], tokenBlock("fixture"), core).errors).toContain(
			"manifest: must be a JSON object",
		);
	});
});

describe("size", () => {
	it("rejects CSS over 40 KB", () => {
		const filler = `html[data-skin="fixture"] .x{color:red}`.repeat(1200);
		expect(
			check(`${tokenBlock("fixture")}${filler}`).errors.some((e) => /limit 40 KB/.test(e)),
		).toBe(true);
	});
});

describe("reduced motion", () => {
	it("requires a prefers-reduced-motion block when animating", () => {
		const anim = `${tokenBlock("fixture")}@keyframes spin{from{transform:rotate(0)}to{transform:rotate(1turn)}}html[data-skin="fixture"] .x{animation:spin 1s}`;
		expect(check(anim).errors.some((e) => /prefers-reduced-motion/.test(e))).toBe(true);
		const ok = `${anim}@media (prefers-reduced-motion: reduce){html[data-skin="fixture"] .x{animation:none}}`;
		expect(check(ok).errors).toEqual([]);
	});
});

describe("walk()", () => {
	it("reports unterminated strings instead of looping", () => {
		const start = Date.now();
		const r = walk('a[x="oops{color:red}');
		expect(Date.now() - start).toBeLessThan(500);
		expect(r.errors).toContain("unterminated string");
	});
});

describe("postcss re-serialisation", () => {
	it("drops comments and keeps the rules", () => {
		const r = reserializeCss(`/* hi */html[data-skin="x"]{--bg:red /* inline */}`);
		expect("css" in r && r.css).toBe(`html[data-skin="x"]{--bg:red /* inline */}`);
	});

	it("reports CSS postcss cannot parse", () => {
		const r = reserializeCss(`html[data-skin="x"]{--bg:red`);
		expect("error" in r && r.error).toMatch(/could not be parsed/);
	});

	it("validateSkin returns the re-serialised CSS, its hash and size", async () => {
		const css = `/* a comment */\n${tokenBlock("fixture")}`;
		const r = await validateSkin({ manifest: manifest({ $schema: "x.json" }), css }, core);
		expect(r.ok).toBe(true);
		expect(r.css).toBe(tokenBlock("fixture"));
		expect(r.hash).toBe(await skinHash(r.css ?? ""));
		expect(r.size).toBe(new TextEncoder().encode(r.css ?? "").length);
		expect(r.manifest && "$schema" in r.manifest).toBe(false);
	});

	it("validateSkin refuses an invalid skin and returns no CSS", async () => {
		const r = await validateSkin(
			{ manifest: manifest(), css: `${tokenBlock("fixture")}body{display:none}</style>` },
			core,
		);
		expect(r.ok).toBe(false);
		expect(r.css).toBeNull();
		expect(r.errors.length).toBeGreaterThan(0);
	});

	it("validateSkin refuses a reduced-motion block that only exists in a comment", async () => {
		const css = `${tokenBlock("fixture")}@keyframes k{to{opacity:.5}}html[data-skin="fixture"] .x{animation:k 1s}/* prefers-reduced-motion: reduce */`;
		const r = await validateSkin({ manifest: manifest(), css }, core);
		expect(r.ok).toBe(false);
		expect(r.errors.some((e) => /prefers-reduced-motion/.test(e))).toBe(true);
	});

	it("validateSkin rejects non-string CSS", async () => {
		const r = await validateSkin({ manifest: manifest(), css: 42 }, core);
		expect(r.errors).toEqual(["css must be a string"]);
	});
});
