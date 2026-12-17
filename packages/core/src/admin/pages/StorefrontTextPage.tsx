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
import { TabBar, TabPanel, UnsavedMark } from "../ui/Tabs";
import {
	type LaidOutTab,
	layOutStorefrontText,
	takeKeys,
	unsavedKeys,
} from "./storefront-text-tabs";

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

	const reload = useCallback(
		async (keepDraft = false) => {
			setLoadError(null);
			try {
				const s = await api.get<SettingsShape>("admin/settings");
				setSaved(s);
				if (!keepDraft) setDraft(savedMap(s));
			} catch (err) {
				setLoadError(err instanceof Error ? err.message : "Failed to load storefront text");
			}
		},
		[api],
	);

	useEffect(() => {
		void reload();
	}, [reload]);

	const baseline = useMemo(() => savedMap(saved), [saved]);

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

	/** Save one tab: its keys go over what is saved, other tabs' edits stay unsaved in the draft. */
	async function save(tab: LaidOutTab): Promise<void> {
		const keys = tabKeys(tab);
		if (unsavedKeys(baseline, draft, keys).length === 0) return;
		setSaving(true);
		try {
			await api.post("admin/settings", { storefrontText: takeKeys(baseline, draft, keys) });
			await reload(true);
			toast.success(`${tab.title} text saved`);
		} catch (err) {
			toast.error("Save failed", err instanceof Error ? err.message : "Unknown error");
		} finally {
			setSaving(false);
		}
	}

	function discard(tab: LaidOutTab): void {
		setDraft((prev) => takeKeys(prev, baseline, tabKeys(tab)));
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

	const unsavedIn = (entries: readonly { key: string }[]) =>
		unsavedKeys(
			baseline,
			draft,
			entries.map((e) => e.key),
		).length;

	const overrideCount = Object.keys(baseline).length;
	const canSave = saved._canManagePayments === true;
	const tab = TABS.find((t) => t.id === openTab) ?? TABS[0];
	const section = tab ? (tab.sections[openSection] ?? tab.sections[0]) : undefined;
	const tabUnsaved = tab ? unsavedIn(tab.sections.flatMap((s) => s.entries)) : 0;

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
						: `${overrideCount} override${overrideCount === 1 ? "" : "s"} saved.`}
				</p>
				{!canSave && <Alert type="info">Only an admin can change storefront text.</Alert>}
			</Card>

			<TabBar
				idPrefix="dc-sftext"
				label="Storefront text"
				active={openTab}
				onSelect={(id) => {
					setOpenTab(id);
					setOpenSection(0);
				}}
				tabs={TABS.map((t) => ({
					id: t.id,
					label: (
						<>
							{t.title}
							<UnsavedMark count={unsavedIn(t.sections.flatMap((s) => s.entries))} />
						</>
					),
				}))}
			/>

			{tab && section && (
				<TabPanel idPrefix="dc-sftext" id={tab.id} active={tab.id}>
					<p style={{ margin: 0, color: T.textMuted, fontSize: "0.88em", lineHeight: 1.5 }}>
						{tab.description}
					</p>
					{tab.sections.length > 1 && (
						<TabBar
							idPrefix={`dc-sftext-${tab.id}`}
							label={`${tab.title} sections`}
							active={String(tab.sections.indexOf(section))}
							onSelect={(i) => setOpenSection(Number(i))}
							tabs={tab.sections.map((s, i) => ({
								id: String(i),
								label: (
									<>
										{s.title}
										<UnsavedMark count={unsavedIn(s.entries)} />
									</>
								),
							}))}
						/>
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
					<div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
						<Button
							variant="primary"
							disabled={!canSave || tabUnsaved === 0 || saving}
							onClick={() => void save(tab)}
						>
							{saving ? "Saving…" : `Save ${tab.title}`}
						</Button>
						<Button disabled={tabUnsaved === 0 || saving} onClick={() => discard(tab)}>
							Discard
						</Button>
						<span style={{ color: T.textSubtle, fontSize: "0.85em" }}>
							{tabUnsaved === 0
								? `No unsaved changes on ${tab.title}.`
								: `${tabUnsaved} unsaved change${tabUnsaved === 1 ? "" : "s"} on ${tab.title}. Other tabs keep theirs until you save them.`}
						</span>
					</div>
				</TabPanel>
			)}
		</div>
	);
}

/** Every key a tab edits, across its sections. */
function tabKeys(tab: LaidOutTab): string[] {
	return tab.sections.flatMap((s) => s.entries.map((e) => e.key));
}
