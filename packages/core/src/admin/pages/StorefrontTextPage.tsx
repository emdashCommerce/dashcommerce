/**
 * Storefront text: merchant-editable copy for chrome that is not already
 * a content collection or Site Setting. Values persist as
 * `settings:storefrontText` (key → override). Empty keys use the English
 * defaults shipped with the plugin.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { STOREFRONT_TEXT_DEFAULTS, type StorefrontTextMap } from "../../astro/storefront-text";
import { Alert, Button, Card, FormField, Loading, toast, usePluginAPI } from "../kit";
import { T } from "../theme";
import { layOutStorefrontText } from "./storefront-text-tabs";

const TABS = layOutStorefrontText();

interface SettingsShape {
	storefrontText?: StorefrontTextMap | null;
	/** True for an Admin. Editors can read the text but not save it. */
	_canManagePayments?: boolean;
}

function savedMap(saved: SettingsShape | null): StorefrontTextMap {
	const raw = saved?.storefrontText;
	if (!raw || typeof raw !== "object") return {};
	return { ...raw };
}

export function StorefrontTextPage() {
	const api = usePluginAPI();
	const [saved, setSaved] = useState<SettingsShape | null>(null);
	const [draft, setDraft] = useState<StorefrontTextMap>({});
	const [saving, setSaving] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [openTab, setOpenTab] = useState<string>(TABS[0]?.id ?? "");
	const [openSection, setOpenSection] = useState(0);

	const reload = useCallback(async () => {
		setLoadError(null);
		try {
			const s = await api.get<SettingsShape>("admin/settings");
			setSaved(s);
			setDraft(savedMap(s));
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : "Failed to load storefront text");
		}
	}, [api]);

	useEffect(() => {
		void reload();
	}, [reload]);

	const baseline = useMemo(() => savedMap(saved), [saved]);

	const dirty = useMemo(() => {
		const keys = new Set([...Object.keys(baseline), ...Object.keys(draft)]);
		for (const key of keys) {
			if ((draft[key] ?? "") !== (baseline[key] ?? "")) return true;
		}
		return false;
	}, [baseline, draft]);

	function setKey(key: string, value: string): void {
		setDraft((prev) => {
			const next = { ...prev };
			if (value === STOREFRONT_TEXT_DEFAULTS[key]) {
				delete next[key];
			} else {
				next[key] = value;
			}
			return next;
		});
	}

	function resetKey(key: string): void {
		setDraft((prev) => {
			const next = { ...prev };
			delete next[key];
			return next;
		});
	}

	async function save(): Promise<void> {
		if (!dirty) return;
		setSaving(true);
		try {
			await api.post("admin/settings", { storefrontText: draft });
			await reload();
			toast.success("Storefront text saved");
		} catch (err) {
			toast.error("Save failed", err instanceof Error ? err.message : "Unknown error");
		} finally {
			setSaving(false);
		}
	}

	function discard(): void {
		setDraft(baseline);
	}

	if (loadError) {
		return (
			<Card title="Storefront text">
				<Alert type="error" title="Could not load storefront text">
					{loadError}
				</Alert>
				<Button variant="primary" onClick={() => void reload()}>
					Retry
				</Button>
			</Card>
		);
	}
	if (!saved) return <Loading />;

	const changedCount = (entries: readonly { key: string }[]) =>
		entries.filter((e) => Object.prototype.hasOwnProperty.call(draft, e.key)).length;

	const overrideCount = Object.keys(draft).length;
	const canSave = saved._canManagePayments === true;

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 820 }}>
			<Card title="Storefront text">
				<p style={{ margin: "0 0 12px", color: T.textMuted, fontSize: "0.92em", lineHeight: 1.5 }}>
					Change customer-facing chrome without editing templates. Leave a field on its default to
					keep the English shipped with DashCommerce. Marketing copy (hero slides, banners,
					announcements, menus, newsletter body) stays in EmDash content and Site Settings.
				</p>
				<p style={{ margin: 0, color: T.textSubtle, fontSize: "0.85em" }}>
					{overrideCount === 0
						? "No overrides — shoppers see the defaults."
						: `${overrideCount} override${overrideCount === 1 ? "" : "s"} saved in this draft.`}
				</p>
				<div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
					<Button
						variant="primary"
						disabled={!canSave || !dirty || saving}
						onClick={() => void save()}
					>
						{saving ? "Saving…" : "Save"}
					</Button>
					<Button disabled={!dirty || saving} onClick={discard}>
						Discard
					</Button>
				</div>
				{!canSave && <Alert type="info">Only an admin can change storefront text.</Alert>}
			</Card>

			<nav aria-label="Text tabs" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
				{TABS.map((tab) =>
					pill({
						key: tab.id,
						label: tab.title,
						active: tab.id === openTab,
						changed: changedCount(tab.sections.flatMap((s) => s.entries)),
						onClick: () => {
							setOpenTab(tab.id);
							setOpenSection(0);
						},
					}),
				)}
			</nav>

			{TABS.filter((tab) => tab.id === openTab).map((tab) => {
				const section = tab.sections[openSection] ?? tab.sections[0];
				if (!section) return null;
				return (
					<div key={tab.id} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
						<p style={{ margin: 0, color: T.textMuted, fontSize: "0.88em", lineHeight: 1.5 }}>
							{tab.description}
						</p>
						{tab.sections.length > 1 && (
							<nav
								aria-label={`${tab.title} sections`}
								style={{
									display: "flex",
									flexWrap: "wrap",
									gap: 4,
									paddingBottom: 10,
									borderBottom: `1px solid ${T.border}`,
								}}
							>
								{tab.sections.map((s, i) =>
									pill({
										key: s.title,
										label: s.title,
										active: s === section,
										changed: changedCount(s.entries),
										onClick: () => setOpenSection(i),
										small: true,
									}),
								)}
							</nav>
						)}
						<Card key={section.title} title={section.title}>
							{section.description && (
								<p
									style={{
										margin: "0 0 16px",
										color: T.textMuted,
										fontSize: "0.88em",
										lineHeight: 1.5,
									}}
								>
									{section.description}
								</p>
							)}
							{section.entries.map((entry) => {
								const current =
									(Object.prototype.hasOwnProperty.call(draft, entry.key)
										? draft[entry.key]
										: STOREFRONT_TEXT_DEFAULTS[entry.key]) ?? "";
								const isOverride = Object.prototype.hasOwnProperty.call(draft, entry.key);
								return (
									<FormField
										key={entry.key}
										label={entry.label}
										description={
											entry.description
												? `${entry.description} Key: ${entry.key}`
												: `Key: ${entry.key}`
										}
										htmlFor={`sf-${entry.key}`}
									>
										<textarea
											id={`sf-${entry.key}`}
											value={current}
											rows={current.includes("\n") || current.length > 80 ? 3 : 2}
											onChange={(e) => setKey(entry.key, e.currentTarget.value)}
											style={{
												border: `1px solid ${T.border}`,
												borderRadius: 6,
												padding: "6px 10px",
												fontSize: "0.95em",
												width: "100%",
												boxSizing: "border-box",
												background: T.inputBg,
												color: T.inputFg,
												fontFamily: "inherit",
												resize: "vertical",
											}}
										/>
										{isOverride && (
											<button
												type="button"
												onClick={() => resetKey(entry.key)}
												style={{
													marginTop: 4,
													background: "none",
													border: 0,
													padding: 0,
													color: T.accent,
													fontSize: "0.8em",
													cursor: "pointer",
													textDecoration: "underline",
												}}
											>
												Reset to default
											</button>
										)}
									</FormField>
								);
							})}
						</Card>
					</div>
				);
			})}
		</div>
	);
}

/** A tab or sub-tab button; shows how many of its fields are changed. */
function pill(p: {
	key: string;
	label: string;
	active: boolean;
	changed: number;
	onClick: () => void;
	small?: boolean;
}) {
	return (
		<button
			key={p.key}
			type="button"
			aria-pressed={p.active}
			onClick={p.onClick}
			style={{
				border: `1px solid ${p.active ? T.accent : p.small ? "transparent" : T.border}`,
				background: p.active ? T.accentSoft : p.small ? "transparent" : T.surface,
				color: T.text,
				borderRadius: 999,
				padding: p.small ? "4px 10px" : "6px 12px",
				fontSize: p.small ? "0.8em" : "0.85em",
				fontWeight: p.active ? 600 : 500,
				cursor: "pointer",
			}}
		>
			{p.label}
			{p.changed > 0 && (
				<span style={{ marginLeft: 6, color: T.accent }} title={`${p.changed} changed`}>
					· {p.changed}
				</span>
			)}
		</button>
	);
}
