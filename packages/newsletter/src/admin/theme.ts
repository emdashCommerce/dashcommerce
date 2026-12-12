/**
 * Colours follow EmDash's Kumo tokens so the page matches light and dark admin.
 * Same token chain as `@dashcommerce/core` (`--dc-*` → Kumo → light hex).
 */

export const TONE_FALLBACK = {
	info: "#1e3a8a",
	success: "#14532d",
	warning: "#78350f",
	danger: "#b91c1c",
} as const;

const tone = (name: string, fallback: string) =>
	`color-mix(in oklab, var(--text-color-kumo-${name}, ${fallback}) 60%, var(--text-color-kumo-default, ${fallback}))`;
const tint = (colour: string, percent: number) =>
	`color-mix(in srgb, ${colour} ${percent}%, var(--color-kumo-base, #fff))`;

const info = tone("info", TONE_FALLBACK.info);
const success = tone("success", TONE_FALLBACK.success);
const warning = tone("warning", TONE_FALLBACK.warning);
const danger = tone("danger", TONE_FALLBACK.danger);
const accent = "var(--color-kumo-brand, #2563eb)";

export const T = {
	text: "var(--dc-card-fg, var(--text-color-kumo-default, #18181b))",
	textStrong: "var(--text-color-kumo-strong, #09090b)",
	textMuted: "var(--dc-text-muted, var(--text-color-kumo-subtle, #3f3f46))",
	textSubtle: "var(--dc-text-subtle, var(--text-color-kumo-subtle, #52525b))",
	textPlaceholder: "var(--text-color-kumo-placeholder, #71717a)",
	label: "var(--dc-label, var(--text-color-kumo-default, #3f3f46))",
	surface: "var(--dc-card-bg, var(--color-kumo-base, #fff))",
	surfaceSunken: "var(--color-kumo-tint, #f4f4f5)",
	inputBg: "var(--dc-input-bg, var(--color-kumo-control, #fff))",
	inputFg: "var(--dc-input-fg, var(--text-color-kumo-default, #18181b))",
	border: "var(--dc-border, var(--color-kumo-line, #d4d4d8))",
	hairline: "var(--dc-hairline, var(--color-kumo-hairline, #e4e4e7))",
	accent,
	link: "var(--text-color-kumo-link, #2563eb)",
	/** Inverse of the page in either mode (same pairing as core). */
	primaryBg: "var(--text-color-kumo-default, #111)",
	primaryFg: "var(--color-kumo-base, #fff)",
	dangerBg: "#b91c1c",
	dangerBorder: "#991b1b",
	onFill: "#fff",
	info,
	success,
	warning,
	danger,
	infoBg: tint(info, 10),
	successBg: tint(success, 10),
	warningBg: tint(warning, 12),
	dangerBg10: tint(danger, 10),
	shadowSm: "0 1px 2px rgba(0, 0, 0, 0.04)",
} as const;

export const TONES = {
	info: { bg: T.infoBg, fg: T.info, border: tint(info, 35) },
	success: { bg: T.successBg, fg: T.success, border: tint(success, 35) },
	warning: { bg: T.warningBg, fg: T.warning, border: tint(warning, 35) },
	error: { bg: T.dangerBg10, fg: T.danger, border: tint(danger, 35) },
} as const;
