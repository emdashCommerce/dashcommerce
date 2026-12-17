/** The Customize tab's brand-font picker only accepts names from the bundled list. */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FontPicker, GoogleFontsList } from "../src/admin/pages/FontPicker";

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
});
