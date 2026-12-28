/**
 * Appearance: pick the storefront's skin (docs/specs/templates-and-skins.md §4).
 *
 * Lists the built-in skins and skins uploaded here, with a swatch, colour
 * scheme and source. Admins can activate a skin (or go back to the
 * template's default look), preview one in a new tab, upload a skin (a .zip,
 * or its `dashcommerce-skin.json` and CSS file together), delete an uploaded
 * skin, and let every visitor preview skins with `?skin=` (demo stores).
 * Editors see the list read-only.
 */

import { API_BASE, apiFetch } from "@emdash-cms/admin";
import { type ChangeEvent, useCallback, useEffect, useRef, useState } from "react";
import type {
	SkinColorSchemeDef,
	SkinColorSelection,
	SkinColorToken,
} from "../../astro/skin-colors";
import type { SkinOptionDef, StorefrontSkinOptions } from "../../astro/skin-options";
import { GetMoreSkinsCallout } from "../MarketplaceLink";
import { Alert, Button, Card, Loading, Toggle, confirm, toast, usePluginAPI } from "../kit";
import { responseErrorMessage } from "../response-error";
import { T, TONES } from "../theme";
import { TabBar, TabPanel } from "../ui/Tabs";
import { SkinColorsEditor } from "./SkinColorsEditor";
import { SkinOptionsEditor } from "./SkinOptionsEditor";

interface SkinManifestView {
	id: string;
	name: string;
	version: string;
	colorScheme: "light" | "dark";
	swatch: [string, string, string];
	description?: string;
	author?: string;
	colors?: SkinColorToken[];
	schemes?: SkinColorSchemeDef[];
	options?: SkinOptionDef[];
}

interface SkinRow {
	id: string;
	source: "builtin" | "uploaded";
	manifest: SkinManifestView;
	hash: string;
	size: number;
	uploadedAt?: string;
	active: boolean;
	cssHref: string;
}

interface SkinsResponse {
	skins: SkinRow[];
	activeSkin: string;
	colors: SkinColorSelection | null;
	options?: StorefrontSkinOptions;
	allowSkinPreview: boolean;
	canManage: boolean;
}

interface UploadReport {
	ok: boolean;
	title: string;
	errors: string[];
	warnings: string[];
}

const UPLOAD_URL = `${API_BASE}/plugins/dashcommerce/admin/skins/upload`;
const UPLOAD_ZIP_URL = `${API_BASE}/plugins/dashcommerce/admin/skins/upload-zip`;

async function readReport(res: Response, fallback: string): Promise<UploadReport> {
	let body: {
		error?: unknown;
		errors?: unknown;
		warnings?: unknown;
		replaced?: unknown;
		skin?: { manifest?: { name?: string } };
	} = {};
	try {
		body = await res.clone().json();
	} catch {
		// Not JSON: fall through to the generic message.
	}
	const list = (v: unknown) =>
		Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
	if (res.ok) {
		const name = body.skin?.manifest?.name ?? "Skin";
		return {
			ok: true,
			title: body.replaced ? `${name} updated` : `${name} uploaded`,
			errors: [],
			warnings: list(body.warnings),
		};
	}
	return {
		ok: false,
		title: typeof body.error === "string" ? body.error : await responseErrorMessage(res, fallback),
		errors: list(body.errors),
		warnings: list(body.warnings),
	};
}

function Swatch({ colours }: { colours: [string, string, string] }) {
	const [bg, text, accent] = colours;
	return (
		<div
			aria-hidden="true"
			style={{
				display: "flex",
				alignItems: "center",
				gap: 10,
				height: 64,
				padding: "0 14px",
				borderRadius: 6,
				background: bg,
				border: `1px solid ${T.hairline}`,
			}}
		>
			<span style={{ color: text, fontWeight: 700, fontSize: 22 }}>Aa</span>
			<span style={{ flex: 1, height: 6, borderRadius: 3, background: text, opacity: 0.35 }} />
			<span style={{ width: 28, height: 28, borderRadius: 14, background: accent }} />
		</div>
	);
}

function Badge({ children, tone }: { children: string; tone?: "success" }) {
	const style = tone
		? { background: TONES[tone].bg, color: TONES[tone].fg, borderColor: TONES[tone].border }
		: { background: T.surfaceSunken, color: T.textMuted, borderColor: T.hairline };
	return (
		<span
			style={{
				display: "inline-block",
				padding: "1px 8px",
				border: "1px solid",
				borderRadius: 999,
				fontSize: "0.75rem",
				fontWeight: 600,
				...style,
			}}
		>
			{children}
		</span>
	);
}

type AppearanceTab = "skins" | "customize" | "settings";

export function AppearancePage() {
	const api = usePluginAPI();
	const [data, setData] = useState<SkinsResponse | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [report, setReport] = useState<UploadReport | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const [tab, setTab] = useState<AppearanceTab>("skins");
	const [customizing, setCustomizing] = useState("");

	const reload = useCallback(async () => {
		setLoadError(null);
		try {
			setData(await api.get<SkinsResponse>("admin/skins"));
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : "Failed to load skins");
		}
	}, [api]);

	useEffect(() => {
		reload();
	}, [reload]);

	async function activate(id: string, label: string) {
		setBusy(`activate:${id}`);
		try {
			await api.post("admin/skins/activate", { id });
			toast.success(id ? `${label} is now the store's skin` : "Using the template's default look");
			await reload();
		} catch (err) {
			toast.error("Could not change the skin", err instanceof Error ? err.message : undefined);
		} finally {
			setBusy(null);
		}
	}

	async function remove(skin: SkinRow) {
		const ok = await confirm({
			title: `Delete ${skin.manifest.name}?`,
			description: skin.active
				? "This skin is active. Deleting it puts the store back on the template's default look."
				: "The skin is removed from this store. You can upload it again later.",
			confirmLabel: "Delete",
			destructive: true,
		});
		if (!ok) return;
		setBusy(`delete:${skin.id}`);
		try {
			await api.post("admin/skins/delete", { id: skin.id });
			toast.success(`${skin.manifest.name} deleted`);
			await reload();
		} catch (err) {
			toast.error("Could not delete the skin", err instanceof Error ? err.message : undefined);
		} finally {
			setBusy(null);
		}
	}

	async function setPreview(next: boolean) {
		setBusy("preview");
		try {
			await api.post("admin/settings", { allowSkinPreview: next });
			await reload();
		} catch (err) {
			toast.error("Could not save", err instanceof Error ? err.message : undefined);
		} finally {
			setBusy(null);
		}
	}

	async function upload(e: ChangeEvent<HTMLInputElement>) {
		const files = [...(e.currentTarget.files ?? [])];
		e.currentTarget.value = "";
		if (files.length === 0) return;
		setReport(null);
		setBusy("upload");
		try {
			const zip = files.find((f) => /\.zip$/i.test(f.name));
			let res: Response;
			if (zip) {
				res = await apiFetch(UPLOAD_ZIP_URL, {
					method: "POST",
					headers: { "Content-Type": "application/zip" },
					body: await zip.arrayBuffer(),
				});
			} else {
				const manifestFile = files.find((f) => /\.json$/i.test(f.name));
				const cssFile = files.find((f) => /\.css$/i.test(f.name));
				if (!manifestFile || !cssFile) {
					setReport({
						ok: false,
						title: "Choose a skin .zip, or its dashcommerce-skin.json and CSS file together.",
						errors: [],
						warnings: [],
					});
					return;
				}
				res = await apiFetch(UPLOAD_URL, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ manifest: await manifestFile.text(), css: await cssFile.text() }),
				});
			}
			const result = await readReport(res, `Upload failed with ${res.status}`);
			setReport(result);
			if (result.ok) {
				toast.success(result.title);
				await reload();
			}
		} catch (err) {
			setReport({
				ok: false,
				title: err instanceof Error ? err.message : "Upload failed",
				errors: [],
				warnings: [],
			});
		} finally {
			setBusy(null);
		}
	}

	if (loadError) {
		return (
			<Card title="Appearance">
				<Alert type="error" title="Could not load skins">
					{loadError}
				</Alert>
				<Button variant="primary" onClick={reload}>
					Retry
				</Button>
			</Card>
		);
	}
	if (!data) return <Loading />;

	const canManage = data.canManage;
	const active = data.skins.find((s) => s.active);
	// Customize opens on the skin picked from Skins, else the active one.
	const customized = data.skins.find((s) => s.id === customizing) ?? active ?? data.skins[0];
	const skinsActiveFirst = [...data.skins].sort((a, b) => Number(b.active) - Number(a.active));

	function customize(id: string) {
		setCustomizing(id);
		setTab("customize");
	}

	const tabs: { id: AppearanceTab; label: string }[] = [
		{ id: "skins", label: "Skins" },
		...(customized
			? [{ id: "customize" as const, label: `Customize: ${customized.manifest.name}` }]
			: []),
		{ id: "settings", label: "Settings" },
	];

	return (
		<div style={{ display: "grid", gap: 16, color: T.text }}>
			<TabBar
				idPrefix="dc-appearance"
				label="Appearance"
				tabs={tabs}
				active={tab}
				onSelect={setTab}
			/>

			{!canManage && <Alert type="info">Only an admin can change the store's skin.</Alert>}

			<TabPanel idPrefix="dc-appearance" id={tab} active={tab}>
				{tab === "skins" && (
					<>
						<div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
							<p style={{ margin: 0, color: T.textMuted, flex: "1 1 320px" }}>
								A skin changes the store's colours, type and small styling details. It never changes
								your content, prices or checkout.{" "}
								{active ? (
									<>
										The store is using <strong>{active.manifest.name}</strong>.
									</>
								) : (
									"The store is using the template's default look."
								)}
							</p>
							<input
								ref={fileInput}
								type="file"
								accept=".zip,.json,.css,application/zip,application/json,text/css"
								multiple
								onChange={upload}
								disabled={!canManage || busy !== null}
								style={{ display: "none" }}
							/>
							<Button
								variant="primary"
								disabled={!canManage || busy !== null}
								onClick={() => fileInput.current?.click()}
							>
								{busy === "upload" ? "Checking…" : "Upload skin…"}
							</Button>
							<a href="/" target="_blank" rel="noopener noreferrer" style={{ color: T.accent }}>
								Open the store
							</a>
						</div>
						{report && (
							<Alert type={report.ok ? "success" : "error"} title={report.title}>
								{report.errors.length > 0 && (
									<ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
										{report.errors.map((e) => (
											<li key={e}>{e}</li>
										))}
									</ul>
								)}
							</Alert>
						)}
						{report && report.warnings.length > 0 && (
							<Alert type="warning" title="Warnings">
								<ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
									{report.warnings.map((w) => (
										<li key={w}>{w}</li>
									))}
								</ul>
							</Alert>
						)}
						<details style={{ color: T.textSubtle, fontSize: "0.9em" }}>
							<summary style={{ cursor: "pointer" }}>What can I upload?</summary>
							<p style={{ margin: "6px 0 0" }}>
								A skin .zip (its <code>dashcommerce-skin.json</code> and CSS file), or the two files
								chosen together. Skins are checked before they are saved: every rule must be scoped
								to the skin, set the required design tokens, stay under 40 KB, and leave core
								components and your hero media visible. Uploading a skin with an existing id
								replaces it.
							</p>
						</details>

						<div
							style={{
								display: "grid",
								gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
								gap: 16,
							}}
						>
							{skinsActiveFirst.map((skin) => (
								<Card key={skin.id} style={{ display: "grid", gap: 10, alignContent: "start" }}>
									<Swatch colours={skin.manifest.swatch} />
									<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
										<strong style={{ color: T.textStrong, marginRight: 4 }}>
											{skin.manifest.name}
										</strong>
										{skin.active && <Badge tone="success">Active</Badge>}
										<Badge>{skin.manifest.colorScheme === "dark" ? "Dark" : "Light"}</Badge>
										<Badge>{skin.source === "builtin" ? "Built-in" : "Uploaded"}</Badge>
									</div>
									{skin.manifest.description && (
										<p style={{ margin: 0, color: T.textMuted, fontSize: "0.9em" }}>
											{skin.manifest.description}
										</p>
									)}
									<p style={{ margin: 0, color: T.textSubtle, fontSize: "0.8em" }}>
										{skin.id} · v{skin.manifest.version} · {(skin.size / 1024).toFixed(1)} KB
										{skin.uploadedAt
											? ` · uploaded ${new Date(skin.uploadedAt).toLocaleDateString()}`
											: ""}
									</p>
									<div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
										<Button
											variant="primary"
											size="sm"
											disabled={busy !== null}
											onClick={() => customize(skin.id)}
										>
											Customize
										</Button>
										{!skin.active && (
											<Button
												size="sm"
												disabled={!canManage || busy !== null}
												onClick={() => activate(skin.id, skin.manifest.name)}
											>
												Activate
											</Button>
										)}
										<a
											href={`/?skin=${encodeURIComponent(skin.id)}`}
											target="_blank"
											rel="noopener noreferrer"
											style={{ color: T.accent, fontSize: "0.9em" }}
										>
											Preview
										</a>
										{skin.source === "uploaded" && (
											<Button
												variant="danger"
												size="sm"
												disabled={!canManage || busy !== null}
												onClick={() => remove(skin)}
												style={{ marginLeft: "auto" }}
											>
												Delete
											</Button>
										)}
									</div>
								</Card>
							))}
						</div>
						<GetMoreSkinsCallout />
					</>
				)}

				{tab === "customize" && customized && (
					<Card
						title={
							customized.active
								? `${customized.manifest.name} (active)`
								: `${customized.manifest.name} (not active)`
						}
					>
						<p style={{ margin: "0 0 16px", color: T.textMuted }}>
							{customized.active
								? "Changes here apply to the store when you save."
								: "Try colours and options for this skin. The store keeps its current look until you activate it."}{" "}
							<button
								type="button"
								onClick={() => setTab("skins")}
								style={{
									background: "none",
									border: 0,
									padding: 0,
									color: T.accent,
									cursor: "pointer",
									textDecoration: "underline",
									font: "inherit",
								}}
							>
								Change skin
							</button>
						</p>
						{(customized.manifest.options?.length ?? 0) > 0 && (
							<div style={{ marginBottom: 24 }}>
								<SkinOptionsEditor
									key={customized.id}
									skin={customized}
									saved={data.options?.[customized.id] ?? null}
									canManage={canManage}
									disabled={busy !== null}
									onSaved={reload}
								/>
							</div>
						)}
						<SkinColorsEditor
							skin={customized}
							saved={data.colors ?? null}
							isActive={customized.active}
							canManage={canManage}
							disabled={busy !== null}
							onSaved={reload}
						/>
					</Card>
				)}

				{tab === "settings" && (
					<>
						<Card title="Default look">
							<p style={{ margin: "0 0 12px", color: T.textMuted }}>
								Turn skins off and show the template's own look.
							</p>
							<Button
								disabled={!canManage || !active || busy !== null}
								onClick={() => activate("", "Default")}
							>
								{active ? "Use default look" : "Using the default look"}
							</Button>
						</Card>
						<Card title="Skin previews">
							<Toggle
								checked={data.allowSkinPreview}
								disabled={!canManage || busy !== null}
								onChange={setPreview}
								label="Let any visitor preview skins with ?skin=<id> (for demo stores)"
							/>
							<p style={{ margin: "8px 0 0", color: T.textSubtle, fontSize: "0.9em" }}>
								Signed-in admins can always preview a skin with its Preview link. Preview pages are
								not indexed by search engines.
							</p>
						</Card>
					</>
				)}
			</TabPanel>
		</div>
	);
}
