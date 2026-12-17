/**
 * Appearance editor: pick a skin scheme, set brand colours and brand fonts.
 * Colours preview as a token sample on this page; fonts preview in a frame
 * served by the plugin (the admin's policy blocks Google Fonts here).
 * For a skin that is not active nothing is saved until "Activate with these
 * changes", because the store keeps one choice (the active skin's).
 */

import { useEffect, useMemo, useState } from "react";
import {
	type ContrastWarning,
	type SkinColorSchemeDef,
	type SkinColorSelection,
	type SkinColorToken,
	contrastWarnings,
	defaultScheme,
	resolveColorValues,
	sanitizeCssColor,
	toColorInputValue,
	tokenRole,
} from "../../astro/skin-colors";
import { Alert, Button, Input, toast, usePluginAPI } from "../kit";
import { FontPicker, GoogleFontsList, fontPreviewUrl, isPickableFont } from "./FontPicker";
import { T } from "../theme";
import { TabBar, TabPanel } from "../ui/Tabs";

export interface SkinColorsSkin {
	id: string;
	manifest: {
		name: string;
		colors?: SkinColorToken[];
		schemes?: SkinColorSchemeDef[];
	};
}

interface Props {
	skin: SkinColorsSkin;
	saved: SkinColorSelection | null;
	/** The store is using this skin now. */
	isActive: boolean;
	canManage: boolean;
	disabled: boolean;
	onSaved: () => Promise<void>;
}

function tokenOfRole(
	colors: SkinColorToken[],
	role: NonNullable<SkinColorToken["role"]>,
): string | undefined {
	return colors.find((t) => tokenRole(t) === role)?.token;
}

function schemePreview(scheme: SkinColorSchemeDef, colors: SkinColorToken[]) {
	const values = resolveColorValues(colors, [scheme], {
		skinId: "x",
		schemeId: scheme.id,
		overrides: {},
	});
	const bg = values[tokenOfRole(colors, "background") ?? "--bg"] ?? values["--bg"];
	const text = values[tokenOfRole(colors, "text") ?? "--text"] ?? values["--text"];
	const accent =
		values[tokenOfRole(colors, "accent") ?? "--accent"] ??
		values[tokenOfRole(colors, "brand") ?? "--brand"] ??
		values["--accent"] ??
		values["--pk"];
	return { bg, text, accent };
}

function warningLabel(colors: SkinColorToken[], token: string): string {
	return colors.find((t) => t.token === token)?.label ?? token;
}

type CustomizeTab = "schemes" | "brand" | "fonts";

export function SkinColorsEditor({ skin, saved, isActive, canManage, disabled, onSaved }: Props) {
	const api = usePluginAPI();
	const colors = skin.manifest.colors ?? [];
	const schemes = skin.manifest.schemes ?? [];
	const [schemeId, setSchemeId] = useState("");
	const [overrides, setOverrides] = useState<Record<string, string>>({});
	const [drafts, setDrafts] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState(false);
	const [heading, setHeading] = useState("");
	const [body, setBody] = useState("");
	const [previewSrc, setPreviewSrc] = useState("");
	const [section, setSection] = useState<CustomizeTab>(schemes.length > 0 ? "schemes" : "brand");

	useEffect(() => {
		const match = saved?.skinId === skin.id;
		setSchemeId(match && saved.schemeId ? saved.schemeId : (defaultScheme(schemes)?.id ?? ""));
		setOverrides(match ? { ...saved.overrides } : {});
		setDrafts({});
		setHeading(match ? (saved.fonts?.heading ?? "") : "");
		setBody(match ? (saved.fonts?.body ?? "") : "");
	}, [skin.id, saved, schemes]);

	// Redraw the store preview shortly after the picks settle.
	useEffect(() => {
		const t = setTimeout(
			() =>
				setPreviewSrc(
					fontPreviewUrl(
						skin.id,
						isPickableFont(heading) ? heading : "",
						isPickableFont(body) ? body : "",
					),
				),
			300,
		);
		return () => clearTimeout(t);
	}, [skin.id, heading, body]);

	const selection: SkinColorSelection = {
		skinId: skin.id,
		schemeId,
		overrides,
	};
	const values = useMemo(
		() => resolveColorValues(colors, schemes, { skinId: skin.id, schemeId, overrides }),
		[colors, schemes, skin.id, schemeId, overrides],
	);
	const warnings = useMemo(() => contrastWarnings(colors, values), [colors, values]);
	const fallbackSchemeId = defaultScheme(schemes)?.id ?? "";
	const savedFonts = saved?.skinId === skin.id ? saved.fonts : undefined;
	const fontsDirty = (savedFonts?.heading ?? "") !== heading || (savedFonts?.body ?? "") !== body;
	const fontsOk = isPickableFont(heading) && isPickableFont(body);
	const dirty =
		fontsDirty ||
		(saved?.skinId === skin.id ? saved.schemeId : fallbackSchemeId) !== schemeId ||
		JSON.stringify(saved?.skinId === skin.id ? saved.overrides : {}) !== JSON.stringify(overrides);

	async function post(path: string, body: unknown, done: string) {
		setBusy(true);
		try {
			await api.post(path, body);
			toast.success(done);
			await onSaved();
		} catch (err) {
			toast.error("Could not save", err instanceof Error ? err.message : undefined);
		} finally {
			setBusy(false);
		}
	}
	const live = `${skin.manifest.name} is now live`;

	// Save carries the fonts; a scheme pick leaves them out so the server keeps the saved ones.
	function persist(next: SkinColorSelection, sendFonts = true) {
		const withFonts = sendFonts ? { ...next, fonts: { heading, body } } : next;
		return isActive
			? post("admin/skins/colors", withFonts, "Changes saved")
			: post("admin/skins/colors", { ...withFonts, activate: true }, live);
	}

	const saveButton = (
		<Button
			variant="primary"
			disabled={!canManage || disabled || busy || !fontsOk || (isActive && !dirty)}
			onClick={() => persist(selection)}
		>
			{busy
				? isActive
					? "Saving…"
					: "Activating…"
				: isActive
					? "Save changes"
					: "Activate with these changes"}
		</Button>
	);

	const fontsSection = (
		<div style={{ display: "grid", gap: 12 }}>
			<div style={{ fontWeight: 600 }}>Fonts</div>
			<p style={{ margin: 0, color: T.textMuted, fontSize: "0.9em" }}>
				Pick Google Fonts for headings and body text. The skin decides where each one appears.
			</p>
			<GoogleFontsList />
			<div
				style={{
					display: "grid",
					gap: 16,
					gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
				}}
			>
				<div style={{ display: "grid", gap: 10, alignContent: "start" }}>
					<FontPicker
						label="Headings"
						value={heading}
						onChange={setHeading}
						disabled={!canManage || disabled}
					/>
					<FontPicker
						label="Body text"
						value={body}
						onChange={setBody}
						disabled={!canManage || disabled}
					/>
					<div>
						<Button
							disabled={!canManage || disabled || busy || (heading === "" && body === "")}
							onClick={() => {
								setHeading("");
								setBody("");
							}}
						>
							Use skin fonts
						</Button>
					</div>
				</div>
				{previewSrc && (
					<iframe
						title="Store preview with these fonts"
						src={previewSrc}
						style={{
							width: "100%",
							height: 360,
							border: `1px solid ${T.hairline}`,
							borderRadius: 8,
						}}
					/>
				)}
			</div>
		</div>
	);

	if (colors.length === 0) {
		return (
			<div style={{ display: "grid", gap: 16 }}>
				<Alert type="info" title="No colour tokens">
					This skin does not declare colour tokens, so schemes and brand colours are not available.
					Skins that ship `colors` and `schemes` in dashcommerce-skin.json can be restyled here.
				</Alert>
				{fontsSection}
				<div>{saveButton}</div>
			</div>
		);
	}

	function pickScheme(id: string) {
		setSchemeId(id);
		setOverrides({});
		setDrafts({});
		// Only the active skin saves on pick; another skin waits for Activate.
		if (canManage && isActive) {
			void persist({ skinId: skin.id, schemeId: id, overrides: {} }, false);
		}
	}

	function commitToken(token: string, raw: string) {
		const trimmed = raw.trim();
		const scheme = schemes.find((s) => s.id === schemeId);
		const base = scheme?.values[token] ?? colors.find((t) => t.token === token)?.default;
		if (trimmed === "" || trimmed === base) {
			const next = { ...overrides };
			delete next[token];
			setOverrides(next);
			setDrafts((d) => {
				const n = { ...d };
				delete n[token];
				return n;
			});
			return;
		}
		const safe = sanitizeCssColor(trimmed);
		if (!safe) return;
		setOverrides({ ...overrides, [token]: safe });
		setDrafts((d) => {
			const n = { ...d };
			delete n[token];
			return n;
		});
	}

	function resetToken(token: string) {
		const next = { ...overrides };
		delete next[token];
		setOverrides(next);
		setDrafts((d) => {
			const n = { ...d };
			delete n[token];
			return n;
		});
	}

	const previewBg = values[tokenOfRole(colors, "background") ?? "--bg"] ?? T.surface;
	const previewText = values[tokenOfRole(colors, "text") ?? "--text"] ?? T.text;
	const previewMuted = values[tokenOfRole(colors, "muted") ?? "--text-muted"] ?? T.textMuted;
	const previewSurface = values[tokenOfRole(colors, "surface") ?? "--surface"] ?? T.surface;
	const previewAccent = values[tokenOfRole(colors, "accent") ?? "--accent"] ?? T.accent;
	const previewOn = values[tokenOfRole(colors, "button-text") ?? "--accent-on"] ?? T.primaryFg;
	const previewBorder = values[tokenOfRole(colors, "border") ?? "--border"] ?? T.border;
	// A skin without schemes falls back to Brand colours.
	const openSection = section === "schemes" && schemes.length === 0 ? "brand" : section;
	const previewBrand =
		values[tokenOfRole(colors, "brand") ?? "--brand"] ?? values["--pk"] ?? previewAccent;

	return (
		<div style={{ display: "grid", gap: 16 }}>
			<p style={{ margin: 0, color: T.textMuted }}>
				Colour schemes restyle <strong>{skin.manifest.name}</strong> without a rebuild. Brand
				colours override the selected scheme. Leave a field on the scheme value to use the scheme
				as-is.
			</p>

			<TabBar
				idPrefix="dc-skin-customize"
				label="Customize skin"
				active={openSection}
				onSelect={setSection}
				tabs={[
					...(schemes.length > 0 ? [{ id: "schemes" as const, label: "Schemes" }] : []),
					{ id: "brand", label: "Brand colours" },
					{ id: "fonts", label: "Fonts" },
				]}
			/>
			{schemes.length > 0 && (
				<TabPanel idPrefix="dc-skin-customize" id="schemes" active={openSection}>
					<div
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
							gap: 10,
						}}
					>
						{schemes.map((scheme) => {
							const sw = schemePreview(scheme, colors);
							const selected = scheme.id === schemeId;
							return (
								<button
									key={scheme.id}
									type="button"
									disabled={!canManage || disabled || busy}
									onClick={() => pickScheme(scheme.id)}
									style={{
										display: "grid",
										gap: 8,
										padding: 10,
										borderRadius: 8,
										border: selected ? `2px solid ${T.accent}` : `1px solid ${T.hairline}`,
										background: T.surface,
										cursor: canManage ? "pointer" : "default",
										textAlign: "left",
										color: T.text,
									}}
								>
									<div
										aria-hidden="true"
										style={{
											height: 44,
											borderRadius: 6,
											background: sw.bg,
											border: `1px solid ${T.hairline}`,
											display: "flex",
											alignItems: "center",
											justifyContent: "space-between",
											padding: "0 10px",
										}}
									>
										<span style={{ color: sw.text, fontWeight: 700 }}>Aa</span>
										<span
											style={{
												width: 18,
												height: 18,
												borderRadius: 9,
												background: sw.accent,
											}}
										/>
									</div>
									<span style={{ fontWeight: 600, fontSize: "0.9em" }}>{scheme.name}</span>
								</button>
							);
						})}
					</div>
				</TabPanel>
			)}
			<TabPanel idPrefix="dc-skin-customize" id="brand" active={openSection}>
				<div
					style={{
						display: "grid",
						gridTemplateColumns: "minmax(0, 1fr) minmax(220px, 280px)",
						gap: 16,
						alignItems: "start",
					}}
				>
					<div style={{ display: "grid", gap: 10 }}>
						{colors.map((token) => {
							const current =
								drafts[token.token] ?? overrides[token.token] ?? values[token.token] ?? "";
							const hex = toColorInputValue(current);
							const overridden = Object.hasOwn(overrides, token.token);
							return (
								<div
									key={token.token}
									style={{
										display: "grid",
										gridTemplateColumns: "1fr auto auto",
										gap: 8,
										alignItems: "end",
									}}
								>
									<Input
										label={`${token.label} (${token.token})`}
										value={current}
										disabled={!canManage || disabled || busy}
										onChange={(e) =>
											setDrafts((d) => ({ ...d, [token.token]: e.currentTarget.value }))
										}
										onBlur={(e) => commitToken(token.token, e.currentTarget.value)}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												e.currentTarget.blur();
											}
										}}
										spellCheck={false}
										autoComplete="off"
									/>
									{hex && (
										<input
											type="color"
											aria-label={token.label}
											value={hex}
											disabled={!canManage || disabled || busy}
											onChange={(e) => {
												const next = e.currentTarget.value;
												setDrafts((d) => ({ ...d, [token.token]: next }));
												commitToken(token.token, next);
											}}
											style={{
												width: 40,
												height: 36,
												padding: 0,
												border: `1px solid ${T.border}`,
												borderRadius: 6,
												background: T.inputBg,
												cursor: canManage ? "pointer" : "default",
											}}
										/>
									)}
									<Button
										size="sm"
										disabled={!canManage || disabled || busy || !overridden}
										onClick={() => resetToken(token.token)}
									>
										Reset
									</Button>
								</div>
							);
						})}
						<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
							<Button
								disabled={!canManage || disabled || busy || Object.keys(overrides).length === 0}
								onClick={() => {
									setOverrides({});
									setDrafts({});
								}}
							>
								Reset all to scheme
							</Button>
						</div>
					</div>

					<div
						style={{
							border: `1px solid ${T.hairline}`,
							borderRadius: 8,
							overflow: "hidden",
							background: previewBg,
							color: previewText,
						}}
					>
						<div style={{ padding: 16, display: "grid", gap: 10 }}>
							<div style={{ fontWeight: 700, fontSize: "1.05em" }}>Live preview</div>
							<p style={{ margin: 0, fontSize: "0.9em" }}>Body text on the page background.</p>
							<p style={{ margin: 0, fontSize: "0.85em", color: previewMuted }}>
								Muted text for prices and captions.
							</p>
							<div
								style={{
									background: previewSurface,
									border: `1px solid ${previewBorder}`,
									borderRadius: 8,
									padding: 12,
								}}
							>
								<div style={{ fontWeight: 600, marginBottom: 6 }}>Surface</div>
								<div style={{ color: previewBrand, fontWeight: 600, fontSize: "0.9em" }}>
									Brand colour
								</div>
							</div>
							<button
								type="button"
								tabIndex={-1}
								style={{
									border: 0,
									borderRadius: 8,
									padding: "10px 14px",
									background: previewAccent,
									color: previewOn,
									fontWeight: 700,
									cursor: "default",
								}}
							>
								Add to cart
							</button>
						</div>
					</div>
				</div>
			</TabPanel>
			<TabPanel idPrefix="dc-skin-customize" id="fonts" active={openSection}>
				{fontsSection}
			</TabPanel>
			<div>{saveButton}</div>

			{warnings.length > 0 && (
				<Alert type="warning" title="Contrast">
					<ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
						{warnings.map((w: ContrastWarning) => (
							<li key={`${w.tokenA}-${w.tokenB}`}>
								{warningLabel(colors, w.tokenA)} on {warningLabel(colors, w.tokenB)} is{" "}
								{w.ratio.toFixed(1)}:1 (needs 4.5:1 for AA).
							</li>
						))}
					</ul>
					<p style={{ margin: "8px 0 0", color: T.textSubtle, fontSize: "0.85em" }}>
						This is a warning, not a block. Check the preview before you save.
					</p>
				</Alert>
			)}
		</div>
	);
}
