/**
 * getActiveSkin(): the store's skin setting, and the `?skin=` preview rules
 * of spec §4.3 (admins, or everyone when allowSkinPreview is on; dc_skin
 * cookie; ?skin=default clears it).
 */

import { describe, expect, it } from "bun:test";
import {
	SKIN_PREVIEW_COOKIE,
	getActiveSkin,
	hasSkinPreviewParam,
	resolveStorefrontSkin,
	withoutSkinParam,
} from "../src/astro/skins";
import { BUILTIN_SKINS } from "../src/astro/skins-builtin.generated";

function jar(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	const ops: string[] = [];
	return {
		ops,
		values,
		get: (name: string) => (values.has(name) ? { value: values.get(name) as string } : undefined),
		set: (name: string, value: string) => {
			values.set(name, value);
			ops.push(`set ${name}=${value}`);
		},
		delete: (name: string) => {
			values.delete(name);
			ops.push(`delete ${name}`);
		},
	};
}

function settings(values: Record<string, unknown>) {
	return async (key: string) => values[key];
}

const precision = BUILTIN_SKINS.find((s) => s.manifest.id === "precision");
const ADMIN_LOCALS = { user: { role: 50 } };

describe("getActiveSkin", () => {
	it("returns null when no skin is set", async () => {
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/"), cookies: jar() },
			settings({}),
		);
		expect(skin).toBeNull();
	});

	it("returns the stored built-in skin with its CSS and font links", async () => {
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/shop"), cookies: jar() },
			settings({ storefrontSkin: "precision" }),
		);
		expect(skin).toEqual({
			id: "precision",
			colorScheme: "dark",
			cssHref: `/_emdash/api/plugins/dashcommerce/skins/css?id=precision&v=${precision?.hash}`,
			fontsHref: `https://fonts.googleapis.com/css2?${precision?.manifest.fonts}&display=swap`,
			brandFontsHref: null,
			colorCss: "",
			colorCssHash: "0",
			colorsHref: null,
			preview: false,
			options: {},
			optionAttrs: {},
			optionCss: "",
		});
	});

	it("resolves uploaded skins through the index and ignores bad index entries", async () => {
		const index = {
			mine: { colorScheme: "light", hash: "0123456789abcdef" },
			broken: { colorScheme: "light", hash: '"><script>' },
		};
		const mine = await getActiveSkin(
			{ url: new URL("https://s.example/"), cookies: jar() },
			settings({ storefrontSkin: "mine", uploadedSkinsIndex: index }),
		);
		expect(mine?.cssHref).toBe(
			"/_emdash/api/plugins/dashcommerce/skins/css?id=mine&v=0123456789abcdef",
		);
		expect(mine?.fontsHref).toBeNull();
		const broken = await getActiveSkin(
			{ url: new URL("https://s.example/"), cookies: jar() },
			settings({ storefrontSkin: "broken", uploadedSkinsIndex: index }),
		);
		expect(broken).toBeNull();
	});

	it("ignores ?skin= for anonymous visitors when preview is off", async () => {
		const cookies = jar();
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/?skin=bold"), cookies },
			settings({ storefrontSkin: "calm" }),
		);
		expect(skin?.id).toBe("calm");
		expect(skin?.preview).toBe(false);
		expect(cookies.ops).toEqual([]);
	});

	it("honours ?skin= for admins and keeps it in the dc_skin cookie", async () => {
		const cookies = jar();
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/?skin=bold"), cookies, locals: ADMIN_LOCALS },
			settings({ storefrontSkin: "calm" }),
		);
		expect(skin?.id).toBe("bold");
		expect(skin?.preview).toBe(true);
		expect(cookies.ops).toEqual([`set ${SKIN_PREVIEW_COOKIE}=bold`]);
	});

	it("honours ?skin= and the cookie for anyone when allowSkinPreview is on", async () => {
		const on = settings({ storefrontSkin: "", allowSkinPreview: true });
		const viaParam = await getActiveSkin(
			{ url: new URL("https://s.example/?skin=precision"), cookies: jar() },
			on,
		);
		expect(viaParam?.id).toBe("precision");
		const viaCookie = await getActiveSkin(
			{ url: new URL("https://s.example/shop"), cookies: jar({ dc_skin: "bold" }) },
			on,
		);
		expect(viaCookie?.id).toBe("bold");
		expect(viaCookie?.preview).toBe(true);
	});

	it("?skin=default clears the cookie and shows the template default", async () => {
		const cookies = jar({ dc_skin: "bold" });
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/?skin=default"), cookies },
			settings({ storefrontSkin: "calm", allowSkinPreview: true }),
		);
		expect(skin).toBeNull();
		expect(cookies.ops).toEqual([`delete ${SKIN_PREVIEW_COOKIE}`]);
	});

	it("falls back to the stored skin for an unknown preview id", async () => {
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/?skin=nope"), cookies: jar(), locals: ADMIN_LOCALS },
			settings({ storefrontSkin: "calm" }),
		);
		expect(skin?.id).toBe("calm");
	});

	it("ignores ids that are not skin ids", async () => {
		const skin = await getActiveSkin(
			{ url: new URL('https://s.example/?skin="><x'), cookies: jar(), locals: ADMIN_LOCALS },
			settings({ storefrontSkin: "../x" }),
		);
		expect(skin).toBeNull();
	});

	it("emits colour override CSS for a non-default scheme on the active skin", async () => {
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/"), cookies: jar() },
			settings({
				storefrontSkin: "calm",
				storefrontSkinColors: { skinId: "calm", schemeId: "linen-sage", overrides: {} },
			}),
		);
		expect(skin?.colorCss).toContain('html[data-skin="calm"]{');
		expect(skin?.colorCss).toContain("--brand:#7a9a4a");
		expect(skin?.colorsHref).toContain(`v=${skin?.colorCssHash}`);
	});

	it("does not apply colour overrides to a different previewed skin", async () => {
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/?skin=bold"), cookies: jar(), locals: ADMIN_LOCALS },
			settings({
				storefrontSkin: "calm",
				storefrontSkinColors: { skinId: "calm", schemeId: "linen-sage", overrides: {} },
			}),
		);
		expect(skin?.id).toBe("bold");
		expect(skin?.colorCss).toBe("");
	});

	it("resolves uploaded skin options onto attrs and CSS tokens", async () => {
		const options = [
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
		];
		const skin = await getActiveSkin(
			{ url: new URL("https://s.example/"), cookies: jar() },
			settings({
				storefrontSkin: "mine",
				uploadedSkinsIndex: {
					mine: { colorScheme: "light", hash: "0123456789abcdef", options },
				},
				storefrontSkinOptions: { mine: { headerLayout: "stacked" } },
			}),
		);
		expect(skin?.options).toEqual({ headerLayout: "stacked" });
		expect(skin?.optionAttrs).toEqual({ "data-header-layout": "stacked" });
		expect(skin?.optionCss).toBe('html[data-skin="mine"]{--header-layout:stacked}');
		expect(resolveStorefrontSkin).toBe(getActiveSkin);
	});
});

describe("brand fonts on the storefront", () => {
	it("links the brand fonts for the active skin only", async () => {
		const stored = {
			storefrontSkin: "calm",
			storefrontSkinColors: {
				skinId: "calm",
				schemeId: "",
				overrides: {},
				fonts: { heading: "Lato" },
			},
		};
		const calm = await getActiveSkin(
			{ url: new URL("https://s.example/"), cookies: jar() },
			settings(stored),
		);
		expect(calm?.brandFontsHref).toContain("family=Lato:wght@400;500;600;700;800;900");
		expect(calm?.colorsHref).not.toBeNull();
		const bold = await getActiveSkin(
			{ url: new URL("https://s.example/?skin=bold"), cookies: jar(), locals: ADMIN_LOCALS },
			settings(stored),
		);
		expect(bold?.id).toBe("bold");
		expect(bold?.brandFontsHref).toBeNull();
	});
});

describe("font preview on the storefront", () => {
	it("?skin= with font params previews the fonts for admins, without touching the cookie", async () => {
		const cookies = jar();
		const skin = await getActiveSkin(
			{
				url: new URL("https://s.example/?skin=calm&skin_heading=Lato&skin_body="),
				cookies,
				locals: ADMIN_LOCALS,
			},
			settings({ storefrontSkin: "bold" }),
		);
		expect(skin?.id).toBe("calm");
		expect(skin?.brandFontsHref).toContain("family=Lato:");
		expect(skin?.colorsHref).toContain("heading=Lato");
		expect(cookies.ops).toEqual([]);
	});

	it("an unlisted preview font is ignored, and anonymous visitors get no preview", async () => {
		const admin = await getActiveSkin(
			{
				url: new URL("https://s.example/?skin=calm&skin_heading=Nope"),
				cookies: jar(),
				locals: ADMIN_LOCALS,
			},
			settings({}),
		);
		expect(admin?.brandFontsHref).toBeNull();
		const anon = await getActiveSkin(
			{ url: new URL("https://s.example/?skin=calm&skin_heading=Lato"), cookies: jar() },
			settings({ storefrontSkin: "bold" }),
		);
		expect(anon?.id).toBe("bold");
		expect(anon?.brandFontsHref).toBeNull();
	});
});

describe("canonical helpers", () => {
	it("drops only the skin parameter", () => {
		expect(withoutSkinParam("https://s.example/shop?skin=bold&page=2")).toBe(
			"https://s.example/shop?page=2",
		);
		expect(withoutSkinParam(new URL("https://s.example/?skin=bold"))).toBe("https://s.example/");
		expect(withoutSkinParam("https://s.example/a?b=1")).toBe("https://s.example/a?b=1");
		expect(hasSkinPreviewParam(new URL("https://s.example/?skin=x"))).toBe(true);
		expect(hasSkinPreviewParam(new URL("https://s.example/"))).toBe(false);
	});
});

describe("SkinHead colours", () => {
	it("links the colour stylesheet (Astro does not fill in expressions inside <style>)", async () => {
		const { readFile } = await import("node:fs/promises");
		const src = await readFile(
			new URL("../src/astro/components/SkinHead.astro", import.meta.url),
			"utf8",
		);
		expect(src).toContain('<link rel="stylesheet" href={skin.colorsHref}');
		expect(src).not.toMatch(/<style[^>]*>\{skin\.colorCss\}/);
		const brand = src.indexOf('<link rel="stylesheet" href={skin.brandFontsHref}');
		expect(brand).toBeGreaterThan(src.indexOf("href={skin.fontsHref}"));
		expect(src).toContain("(skin.fontsHref || skin.brandFontsHref)");
		expect(src).toContain("set:html={skin.optionCss}");
		expect(src).toContain("dcSkinOptionAttrs");
		expect(src).toContain("document.documentElement");
	});
});
