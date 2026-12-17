import { describe, expect, it } from "bun:test";
import {
	brandFontsDecls,
	brandFontsHref,
	isGoogleFont,
	parseBrandFonts,
} from "../src/astro/brand-fonts";

describe("brand fonts", () => {
	it("accepts listed names only", () => {
		expect(isGoogleFont("Playfair Display")).toBe(true);
		expect(isGoogleFont("Exo 2")).toBe(true);
		for (const bad of ["playfair display", "Nope Font Xyz", "Lato;}", "", 7, null]) {
			expect(isGoogleFont(bad)).toBe(false);
		}
	});

	it("parseBrandFonts drops unlisted names and returns undefined when none remain", () => {
		expect(parseBrandFonts({ heading: "Lato", body: "Gone Font" })).toEqual({ heading: "Lato" });
		expect(parseBrandFonts({ heading: "x" })).toBeUndefined();
		expect(parseBrandFonts("Lato")).toBeUndefined();
	});

	it("brandFontsHref requests each family once with fixed weights", () => {
		expect(brandFontsHref({ heading: "Exo 2", body: "Exo 2" })).toBe(
			"https://fonts.googleapis.com/css2?family=Exo+2:wght@400;500;600;700;800;900&display=swap",
		);
		expect(brandFontsHref({ heading: "Playfair Display", body: "Lato" })).toBe(
			"https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;500;600;700;800;900&family=Lato:wght@400;500;600;700;800;900&display=swap",
		);
		expect(brandFontsHref(undefined)).toBeNull();
	});

	it("brandFontsDecls quotes the name and picks the fallback by category", () => {
		expect(brandFontsDecls({ heading: "Playfair Display", body: "Lato" })).toEqual([
			'--font-display:"Playfair Display",ui-serif, Georgia, serif',
			'--font-sans:"Lato",ui-sans-serif, system-ui, sans-serif',
		]);
		expect(brandFontsDecls({ body: "Roboto Mono" })).toEqual([
			'--font-sans:"Roboto Mono",ui-monospace, monospace',
		]);
	});
});
