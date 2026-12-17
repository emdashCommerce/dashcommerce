/**
 * Brand-font picker for the Customize tab: a text field with type-to-search
 * over the bundled Google Fonts list. Empty means "Skin's own font"; any
 * other text must be a listed name before it can be saved.
 */

import { isGoogleFont } from "../../astro/brand-fonts";
import { GOOGLE_FONTS } from "../../astro/google-fonts.generated";
import { Input } from "../kit";
import { T } from "../theme";

const LIST_ID = "dc-google-fonts";

/** The one <datalist> the pickers share; render it once per page. */
export function GoogleFontsList() {
	return (
		<datalist id={LIST_ID}>
			{GOOGLE_FONTS.map(([name, category]) => (
				<option key={name} value={name} label={category} />
			))}
		</datalist>
	);
}

/**
 * Storefront home page previewing a skin with unsaved fonts. EmDash will not
 * frame its own routes, so the preview frame shows the store itself; the
 * store honours these params for admins only and keeps the preview cookie.
 */
export function fontPreviewUrl(skinId: string, heading: string, body: string): string {
	return `/?${new URLSearchParams({ skin: skinId, skin_heading: heading, skin_body: body })}`;
}

/** True when the picker's text may be saved: empty, or a listed name. */
export function isPickableFont(value: string): boolean {
	return value === "" || isGoogleFont(value);
}

interface Props {
	label: string;
	value: string;
	onChange: (name: string) => void;
	disabled: boolean;
}

export function FontPicker({ label, value, onChange, disabled }: Props) {
	return (
		<div style={{ display: "grid", gap: 4 }}>
			<Input
				label={label}
				list={LIST_ID}
				value={value}
				placeholder="Skin's own font"
				autoComplete="off"
				spellCheck={false}
				disabled={disabled}
				onChange={(e) => onChange(e.currentTarget.value)}
			/>
			{!isPickableFont(value) && (
				<span role="alert" style={{ color: T.danger, fontSize: "0.85em" }}>
					Pick a font from the list
				</span>
			)}
		</div>
	);
}
