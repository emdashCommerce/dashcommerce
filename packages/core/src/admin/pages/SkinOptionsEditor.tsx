/**
 * Appearance: customise options declared on the skin's dashcommerce-skin.json.
 * The list of controls is driven by `manifest.options` — no option ids are
 * hard-coded here, so an uploaded zip can add or change options without a
 * core update.
 */

import { useEffect, useMemo, useState } from "react";
import {
	type SkinOptionDef,
	type SkinOptionValues,
	resolveSkinOptionValues,
} from "../../astro/skin-options";
import { Button, Select, Toggle, toast, usePluginAPI } from "../kit";
import { T } from "../theme";

const PILL_CHOICE_LIMIT = 8;
const EMPTY_OPTIONS: SkinOptionDef[] = [];

export interface SkinOptionsSkin {
	id: string;
	manifest: {
		name: string;
		options?: SkinOptionDef[];
	};
}

interface Props {
	skin: SkinOptionsSkin;
	saved: SkinOptionValues | null;
	canManage: boolean;
	disabled: boolean;
	onSaved: () => Promise<void>;
}

function diffsFromDefault(defs: SkinOptionDef[], values: SkinOptionValues): SkinOptionValues {
	const out: SkinOptionValues = {};
	for (const def of defs) {
		if (values[def.id] !== def.default) {
			const v = values[def.id];
			if (v !== undefined) out[def.id] = v;
		}
	}
	return out;
}

function groupOptions(
	defs: SkinOptionDef[],
): Array<{ title: string | null; items: SkinOptionDef[] }> {
	const groups = new Map<string, SkinOptionDef[]>();
	const ungrouped: SkinOptionDef[] = [];
	for (const def of defs) {
		if (def.group) {
			const list = groups.get(def.group) ?? [];
			list.push(def);
			groups.set(def.group, list);
		} else {
			ungrouped.push(def);
		}
	}
	const out: Array<{ title: string | null; items: SkinOptionDef[] }> = [];
	if (ungrouped.length) out.push({ title: null, items: ungrouped });
	for (const [title, items] of groups) out.push({ title, items });
	return out;
}

function sameValues(a: SkinOptionValues, b: SkinOptionValues): boolean {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const k of keys) {
		if (a[k] !== b[k]) return false;
	}
	return true;
}

export function SkinOptionsEditor({ skin, saved, canManage, disabled, onSaved }: Props) {
	const api = usePluginAPI();
	const defs = skin.manifest.options ?? EMPTY_OPTIONS;
	const [values, setValues] = useState<SkinOptionValues>({});
	const [busy, setBusy] = useState(false);
	const persistedKey = JSON.stringify(resolveSkinOptionValues(defs, saved));

	useEffect(() => {
		setValues(JSON.parse(persistedKey) as SkinOptionValues);
	}, [persistedKey]);

	const sections = useMemo(() => groupOptions(defs), [defs]);
	const resolvedSaved = useMemo(() => resolveSkinOptionValues(defs, saved), [defs, saved]);
	const dirty = !sameValues(values, resolvedSaved);

	if (defs.length === 0) return null;

	async function persist(next: SkinOptionValues, reset = false) {
		setBusy(true);
		try {
			await api.post(
				"admin/skins/options",
				reset
					? { skinId: skin.id, reset: true }
					: { skinId: skin.id, values: diffsFromDefault(defs, next) },
			);
			toast.success(reset ? "Options reset" : "Options saved");
			await onSaved();
		} catch (err) {
			toast.error("Could not save options", err instanceof Error ? err.message : undefined);
		} finally {
			setBusy(false);
		}
	}

	function setOption(id: string, value: string | boolean) {
		setValues((prev) => ({ ...prev, [id]: value }));
	}

	return (
		<div style={{ display: "grid", gap: 16 }}>
			<div>
				<div style={{ fontWeight: 600 }}>Customize options</div>
				<p style={{ margin: "4px 0 0", color: T.textMuted, fontSize: "0.9em" }}>
					Choices this skin declares. They apply on the storefront when {skin.manifest.name} is
					active.
				</p>
			</div>

			{sections.map((section) => (
				<div
					key={section.title === null ? "ungrouped" : `group:${section.title}`}
					style={{ display: "grid", gap: 12 }}
				>
					{section.title && (
						<div style={{ fontWeight: 600, fontSize: "0.9em", color: T.textMuted }}>
							{section.title}
						</div>
					)}
					{section.items.map((def) => (
						<div key={def.id} style={{ display: "grid", gap: 6 }}>
							{def.type === "toggle" ? (
								<Toggle
									checked={values[def.id] === true}
									disabled={!canManage || disabled || busy}
									onChange={(next) => setOption(def.id, next)}
									label={def.label}
								/>
							) : (
								<div style={{ display: "grid", gap: 6 }}>
									<div style={{ fontSize: "0.85em", color: T.label }}>{def.label}</div>
									{(def.choices?.length ?? 0) > PILL_CHOICE_LIMIT ? (
										<Select
											aria-label={def.label}
											value={String(values[def.id] ?? def.default)}
											disabled={!canManage || disabled || busy}
											onChange={(e) => setOption(def.id, e.currentTarget.value)}
											options={(def.choices ?? []).map((c) => ({
												value: c.value,
												label: c.label,
											}))}
										/>
									) : (
										<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
											{(def.choices ?? []).map((choice) => {
												const selected = values[def.id] === choice.value;
												return (
													<button
														key={choice.value}
														type="button"
														disabled={!canManage || disabled || busy}
														onClick={() => setOption(def.id, choice.value)}
														aria-pressed={selected}
														style={{
															padding: "6px 12px",
															borderRadius: 999,
															border: selected
																? `2px solid ${T.accent}`
																: `1px solid ${T.hairline}`,
															background: selected ? T.selected : T.surface,
															color: T.text,
															cursor: canManage ? "pointer" : "default",
															font: "inherit",
															fontSize: "0.9em",
														}}
													>
														{choice.label}
													</button>
												);
											})}
										</div>
									)}
								</div>
							)}
							{def.description && (
								<p style={{ margin: 0, color: T.textSubtle, fontSize: "0.85em" }}>
									{def.description}
								</p>
							)}
						</div>
					))}
				</div>
			))}

			<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
				<Button
					variant="primary"
					disabled={!canManage || disabled || busy || !dirty}
					onClick={() => persist(values)}
				>
					{busy ? "Saving…" : "Save options"}
				</Button>
				<Button
					disabled={!canManage || disabled || busy}
					onClick={() => {
						const defaults = resolveSkinOptionValues(defs, {});
						setValues(defaults);
						void persist(defaults, true);
					}}
				>
					Reset options
				</Button>
			</div>
		</div>
	);
}
