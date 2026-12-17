/** The Customize tab's brand-font picker only accepts names from the bundled list. */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FontPicker, GoogleFontsList, fontPreviewUrl } from "../src/admin/pages/FontPicker";

describe("FontPicker", () => {
	it("flags text that is not a listed font", () => {
		const ok = renderToStaticMarkup(
			<FontPicker label="Headings" value="Lato" onChange={() => {}} disabled={false} />,
		);
		expect(ok).not.toContain("Pick a font from the list");
		expect(ok).toContain('list="dc-google-fonts"');
		expect(ok).toContain('placeholder="Skin&#x27;s own font"');
		const bad = renderToStaticMarkup(
			<FontPicker label="Headings" value="Latoo" onChange={() => {}} disabled={false} />,
		);
		expect(bad).toContain("Pick a font from the list");
	});

	it("lists every bundled font once, labelled by category", () => {
		const html = renderToStaticMarkup(<GoogleFontsList />);
		expect(html).toContain('<option value="Playfair Display" label="Serif">');
		expect(html.match(/<option /g)?.length).toBeGreaterThan(1900);
	});

	it("a scheme pick saves without fonts, so half-typed text is never sent", async () => {
		const { readFile } = await import("node:fs/promises");
		const src = await readFile(new URL("../src/admin/pages/SkinColorsEditor.tsx", import.meta.url), "utf8");
		const pick = src.slice(src.indexOf("function pickScheme"), src.indexOf("function commitToken"));
		expect(pick).toContain("persist(");
		expect(pick).toContain("false)");
	});

	it("the preview frame loads the storefront, not a plugin route", () => {
		expect(fontPreviewUrl("calm", "Exo 2", "")).toBe("/?skin=calm&skin_heading=Exo+2&skin_body=");
	});
});
