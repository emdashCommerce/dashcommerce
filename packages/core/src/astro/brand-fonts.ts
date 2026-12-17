/**
 * Brand fonts: a merchant's heading and body Google Fonts for a skin.
 *
 * Only names in the bundled GOOGLE_FONTS list are ever emitted into a URL,
 * CSS or HTML; that list (letters, digits and single spaces) is the gate.
 */

import { GOOGLE_FONTS, type GoogleFontCategory } from "./google-fonts.generated";

export type { GoogleFontCategory };

export interface BrandFonts {
	heading?: string;
	body?: string;
}

const CATEGORY = new Map<string, GoogleFontCategory>(GOOGLE_FONTS);
const WEIGHTS = ":wght@400;500;600;700;800;900";
const FALLBACK: Partial<Record<GoogleFontCategory, string>> = {
	Serif: "ui-serif, Georgia, serif",
	Monospace: "ui-monospace, monospace",
};
const SANS = "ui-sans-serif, system-ui, sans-serif";

export function isGoogleFont(name: unknown): name is string {
	return typeof name === "string" && CATEGORY.has(name);
}

export function googleFontCategory(name: string): GoogleFontCategory | undefined {
	return CATEGORY.get(name);
}

/** Listed names only; undefined when none are left. */
export function parseBrandFonts(input: unknown): BrandFonts | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
	const r = input as Record<string, unknown>;
	const out: BrandFonts = {};
	if (isGoogleFont(r.heading)) out.heading = r.heading;
	if (isGoogleFont(r.body)) out.body = r.body;
	return out.heading || out.body ? out : undefined;
}

/** Google Fonts stylesheet for the chosen families, or null when none. */
export function brandFontsHref(fonts: BrandFonts | undefined): string | null {
	const names = [...new Set([fonts?.heading, fonts?.body].filter(isGoogleFont))];
	if (names.length === 0) return null;
	const families = names.map((n) => `family=${n.replaceAll(" ", "+")}${WEIGHTS}`).join("&");
	return `https://fonts.googleapis.com/css2?${families}&display=swap`;
}

function stack(name: string): string {
	return `"${name}",${FALLBACK[CATEGORY.get(name) as GoogleFontCategory] ?? SANS}`;
}

/** CSS declarations overriding the skin's heading and body font tokens. */
export function brandFontsDecls(fonts: BrandFonts | undefined): string[] {
	const decls: string[] = [];
	if (isGoogleFont(fonts?.heading)) decls.push(`--font-display:${stack(fonts.heading)}`);
	if (isGoogleFont(fonts?.body)) decls.push(`--font-sans:${stack(fonts.body)}`);
	return decls;
}
