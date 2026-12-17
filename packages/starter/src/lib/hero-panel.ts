/**
 * Homepage hero text-panel options. Editors set these per slide in
 * Content → Hero Slides. The storefront puts the resolved values on
 * `.hero-slide` and `.hero-copy` as `data-hero-panel`, `data-hero-width`
 * and `data-hero-align` so skins can style every combination
 * (docs/specs/templates-and-skins.md §5.1.1).
 *
 * Defaults match the look before these fields existed: a card-sized
 * panel, auto width (fit-content up to a max), left aligned.
 */

export const HERO_PANEL_STYLES = ["card", "none"] as const;
export const HERO_PANEL_WIDTHS = ["auto", "narrow", "wide", "full"] as const;
export const HERO_PANEL_ALIGNS = ["left", "center", "right"] as const;

export type HeroPanelStyle = (typeof HERO_PANEL_STYLES)[number];
export type HeroPanelWidth = (typeof HERO_PANEL_WIDTHS)[number];
export type HeroPanelAlign = (typeof HERO_PANEL_ALIGNS)[number];

function asString(raw: unknown): string {
	return typeof raw === "string" ? raw : String(raw ?? "");
}

export function parseHeroPanelStyle(raw: unknown): HeroPanelStyle {
	return asString(raw) === "none" ? "none" : "card";
}

export function parseHeroPanelWidth(raw: unknown): HeroPanelWidth {
	const value = asString(raw);
	return value === "narrow" || value === "wide" || value === "full" ? value : "auto";
}

export function parseHeroPanelAlign(raw: unknown): HeroPanelAlign {
	const value = asString(raw);
	return value === "center" || value === "right" ? value : "left";
}
