import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	FONTS_PATTERN,
	FONTS_PATTERN_SOURCE,
	MERCHANT_CONTENT_CLASSES,
	REQUIRED_TOKENS,
	checkSkin,
	coreClasses,
	siblingEscapesRoot,
	walk,
} from "./check-skin.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const skinsRoot = resolve(here, "../skins");

const temps: string[] = [];

afterEach(() => {
	while (temps.length) {
		const d = temps.pop();
		if (d) rmSync(d, { recursive: true, force: true });
	}
});

function tokenBlock(id: string) {
	return `html[data-skin="${id}"]{${REQUIRED_TOKENS.map((t) => `${t}:initial`).join(";")}}`;
}

function writeSkin(opts: {
	id?: string;
	css?: string;
	cssFile?: string;
	manifest?: Record<string, unknown>;
	extraFiles?: Record<string, string>;
}) {
	const id = opts.id ?? "fixture";
	const dir = mkdtempSync(join(tmpdir(), "dashcommerce-skin-"));
	temps.push(dir);
	const manifest = {
		id,
		name: "Fixture",
		version: "0.1.0",
		core: ">=0.5.0 <0.7.0",
		tokenContract: 1,
		colorScheme: "light",
		swatch: ["#ffffff", "#111111", "#ff0000"],
		css: opts.cssFile ?? "skin.css",
		...opts.manifest,
	};
	writeFileSync(join(dir, "dashcommerce-skin.json"), JSON.stringify(manifest));
	writeFileSync(
		join(
			dir,
			opts.cssFile && /^[A-Za-z0-9._-]+\.css$/.test(opts.cssFile) ? opts.cssFile : "skin.css",
		),
		opts.css ?? tokenBlock(id),
	);
	if (opts.extraFiles) {
		for (const [name, body] of Object.entries(opts.extraFiles)) {
			writeFileSync(join(dir, name), body);
		}
	}
	return dir;
}

const core = new Set(["dc-product-card", "dc-cart-drawer"]);

describe("reference skins", () => {
	const realCore = coreClasses(repo);
	for (const id of ["calm", "bold", "precision"]) {
		it(`${id} passes check-skin`, () => {
			const r = checkSkin(join(skinsRoot, id), realCore);
			expect(r.errors).toEqual([]);
		});
	}
});

describe("fonts pattern", () => {
	it("accepts the three reference font queries", () => {
		expect(
			FONTS_PATTERN.test(
				"family=Inter:wght@400;500;600;700&family=Nunito+Sans:opsz,wght@6..12,300;6..12,400;6..12,600",
			),
		).toBe(true);
		expect(FONTS_PATTERN.test("family=Archivo:wdth,wght@62..125,400..900")).toBe(true);
		expect(
			FONTS_PATTERN.test(
				"family=Inter:wght@400;500;600&family=Inter+Tight:wght@500;600;700&family=JetBrains+Mono:wght@400;500",
			),
		).toBe(true);
	});

	it("matches the skin schema fonts pattern", () => {
		const schema = JSON.parse(
			readFileSync(resolve(here, "../schemas/dashcommerce-skin.schema.json"), "utf8"),
		);
		expect(schema.properties.fonts.pattern).toBe(FONTS_PATTERN_SOURCE);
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
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}a{content:"/*"} body{display:none} b{content:"*/"}`,
		});
		const r = checkSkin(dir, core);
		expect(r.errors.some((e) => /not scoped|display:none|hides/i.test(e))).toBe(true);
	});

	it("keeps rules after a string that contains comment delimiters", () => {
		const dir = writeSkin({
			css: `html[data-skin="fixture"] a{content:"/*"} ${tokenBlock("fixture")}`,
		});
		const r = checkSkin(dir, core);
		expect(r.errors.filter((e) => e.startsWith("required tokens"))).toEqual([]);
	});

	it("does not desynchronise on escaped quotes", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] a{content:"foo\\"bar"} body{display:none}`,
		});
		const r = checkSkin(dir, core);
		expect(r.errors.some((e) => /not scoped|display:none|hides/i.test(e))).toBe(true);
	});

	it("rejects unterminated strings in selectors without hanging", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}a[x="oops{color:red;display:none}`,
		});
		const start = Date.now();
		const r = checkSkin(dir, core);
		expect(Date.now() - start).toBeLessThan(1000);
		expect(r.errors.some((e) => /unterminated string/i.test(e))).toBe(true);
	});
});

describe("banned functions and at-rules", () => {
	it("rejects URL() case-insensitively", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] a{background:URL(https://evil/x.png)}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /url\(\)/i.test(e))).toBe(true);
	});

	it("rejects url() written with CSS hex escapes", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] a{background:u\\72l(https://evil/x.png)}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /url\(\)/i.test(e))).toBe(true);
	});

	it("rejects url() whose argument contains a quote", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] a{background:url("https://evil/a'b.png")}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /url\(\)|not allowed/i.test(e))).toBe(true);
	});

	it("rejects image-set()", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] a{background:image-set("https://evil/x.png")}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /image-set/i.test(e))).toBe(true);
	});

	it("rejects @import", () => {
		const dir = writeSkin({
			css: `@import url("https://evil/x.css");${tokenBlock("fixture")}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /@import/i.test(e))).toBe(true);
	});

	it("rejects @font-face", () => {
		const dir = writeSkin({
			css: `@font-face{font-family:x;src:local(x)}${tokenBlock("fixture")}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /@font-face/i.test(e))).toBe(true);
	});

	it("rejects @namespace", () => {
		const dir = writeSkin({
			css: `@namespace url(http://www.w3.org/1999/xhtml);${tokenBlock("fixture")}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /@namespace/i.test(e))).toBe(true);
	});

	it("rejects @charset", () => {
		const dir = writeSkin({
			css: `@charset "utf-8";${tokenBlock("fixture")}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /@charset/i.test(e))).toBe(true);
	});

	it("rejects </style> breakout sequences", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}</style><script>alert(1)</script>`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /<\/style>/i.test(e))).toBe(true);
	});

	it("rejects </style> written with CSS hex escapes", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}\\3c/style><script>alert(1)</script>`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /<\/style>/i.test(e))).toBe(true);
	});
});

describe("selector scoping", () => {
	it("rejects ~ sibling combinators on the skin root", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] ~ body{color:red}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /sibling combinator/i.test(e))).toBe(true);
	});

	it("rejects + sibling combinators on the skin root", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"]+body{color:red}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /sibling combinator/i.test(e))).toBe(true);
	});

	it("allows descendant + combinators", () => {
		expect(
			siblingEscapesRoot('html[data-skin="fixture"] .a + .b', 'html[data-skin="fixture"]'),
		).toBe(false);
	});

	it("rejects native CSS nesting inside the skin root", () => {
		const inner = REQUIRED_TOKENS.map((t) => `${t}:initial`).join(";");
		const dir = writeSkin({
			css: `html[data-skin="fixture"]{${inner};body{display:none}}`,
		});
		expect(checkSkin(dir, core).errors.some((e) => /nesting/i.test(e))).toBe(true);
	});
});

describe("core component hiding", () => {
	for (const decl of ["opacity:0", "height:0", "pointer-events:none", "display:none"]) {
		it(`rejects ${decl} on a core component`, () => {
			const dir = writeSkin({
				css: `${tokenBlock("fixture")}html[data-skin="fixture"] .dc-product-card{${decl}}`,
			});
			expect(
				checkSkin(dir, core).errors.some((e) => /hides or reorders a core component/i.test(e)),
			).toBe(true);
		});
	}

	it("warns rather than errors when a template class is hidden", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] .tpl-art{pointer-events:none}`,
		});
		const r = checkSkin(dir, core);
		expect(r.errors).toEqual([]);
		expect(r.warnings.some((w) => /template/i.test(w))).toBe(true);
	});
});

describe("manifest path and schema", () => {
	it("rejects ../ in m.css", () => {
		const dir = writeSkin({
			manifest: { css: "../secret.css" },
		});
		expect(checkSkin(dir, core).errors.some((e) => /css must be a file/i.test(e))).toBe(true);
	});

	it("rejects absolute css paths", () => {
		const dir = writeSkin({
			manifest: { css: "/tmp/evil.css" },
		});
		expect(checkSkin(dir, core).errors.some((e) => /css must be a file/i.test(e))).toBe(true);
	});

	it("does not read a css file outside the skin directory", () => {
		const outside = mkdtempSync(join(tmpdir(), "dashcommerce-outside-"));
		temps.push(outside);
		writeFileSync(join(outside, "stolen.css"), "html{display:none}");
		const dir = writeSkin({
			manifest: { css: "../stolen.css" },
		});
		const r = checkSkin(dir, core);
		expect(r.errors.some((e) => /css must be a file|escapes/i.test(e))).toBe(true);
		expect(r.errors.some((e) => /required tokens/i.test(e))).toBe(false);
	});

	it("rejects fonts injection through extra query parameters", () => {
		const dir = writeSkin({
			manifest: { fonts: 'family=Inter&display=swap"' },
		});
		expect(checkSkin(dir, core).errors.some((e) => /fonts/i.test(e))).toBe(true);
	});

	it("accepts a valid fonts query", () => {
		const dir = writeSkin({
			manifest: { fonts: "family=Inter:wght@400;700" },
		});
		expect(checkSkin(dir, core).errors).toEqual([]);
	});

	it("rejects unknown manifest fields", () => {
		const dir = writeSkin({
			manifest: { extra: true },
		});
		expect(checkSkin(dir, core).errors.some((e) => /unknown field/i.test(e))).toBe(true);
	});

	it("accepts a v2 colours sidecar pasted onto the manifest", () => {
		const dir = writeSkin({
			manifest: {
				colors: [{ token: "--bg", label: "Background", default: "#ffffff" }],
				schemes: [
					{ id: "default", name: "Original", values: { "--bg": "#ffffff" } },
					{ id: "ink", name: "Ink", values: { "--bg": "#111111" } },
				],
			},
		});
		expect(checkSkin(dir, core).errors).toEqual([]);
	});

	it("accepts optional options and rejects an injected choice value", () => {
		const ok = writeSkin({
			manifest: {
				options: [
					{
						id: "headerLayout",
						label: "Header layout",
						type: "select",
						attr: "data-header-layout",
						default: "split",
						choices: [
							{ value: "split", label: "Split" },
							{ value: "stacked", label: "Stacked" },
						],
					},
				],
			},
		});
		expect(checkSkin(ok, core).errors).toEqual([]);
		const bad = writeSkin({
			manifest: {
				options: [
					{
						id: "headerLayout",
						label: "Header layout",
						type: "select",
						default: "a",
						choices: [{ value: "a</style>", label: "A" }],
					},
				],
			},
		});
		expect(checkSkin(bad, core).errors.some((e) => /bad value/.test(e))).toBe(true);
	});

	it("rejects a bad tokenContract", () => {
		const dir = writeSkin({
			manifest: { tokenContract: 2 },
		});
		expect(checkSkin(dir, core).errors.some((e) => /tokenContract/i.test(e))).toBe(true);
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

describe("merchant hero media", () => {
	for (const cls of MERCHANT_CONTENT_CLASSES) {
		it(`rejects hiding .${cls}`, () => {
			const dir = writeSkin({
				css: `${tokenBlock("fixture")}html[data-skin="fixture"] .hero-slide .${cls}{display:none}`,
			});
			expect(checkSkin(dir, core).errors.some((e) => /merchant's hero media/.test(e))).toBe(true);
		});
	}

	it("allows restyling the media", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] .hero-visual-photo{border-radius:12px;object-fit:cover}`,
		});
		expect(checkSkin(dir, core).errors).toEqual([]);
	});

	it("still only warns for template decorations", () => {
		const dir = writeSkin({
			css: `${tokenBlock("fixture")}html[data-skin="fixture"] .hero-accent-bar{display:none}`,
		});
		const r = checkSkin(dir, core);
		expect(r.errors).toEqual([]);
		expect(r.warnings.some((w) => /template/.test(w))).toBe(true);
	});
});
