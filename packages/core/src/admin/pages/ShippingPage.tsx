/**
 * Shipping page — full CRUD for zones, methods and classes.
 *
 * Zones own methods, so the UI renders methods inline under each zone and
 * blocks zone deletion while methods still reference it. Classes are a
 * globally-shared taxonomy (product `shippingClassSlug` points at a slug)
 * and get their own card below.
 *
 * Method config is polymorphic (`flat_rate | free_shipping | local_pickup |
 * weight_based`); the editor swaps the config sub-form based on the chosen
 * type and always produces a well-typed ShippingMethodConfig before saving.
 */

import { type FormEvent, useCallback, useEffect, useId, useMemo, useState } from "react";
import {
	Alert,
	Button,
	Card,
	Combobox,
	FormField,
	Input,
	Loading,
	MoneyMinor,
	MultiSelect,
	NumberInput,
	Select,
	Table,
	Toggle,
	confirm,
	countryOptions,
	currencyOptions,
	toast,
	usePluginAPI,
} from "../kit";
import { EmptyState } from "../ui/EmptyState";
import type {
	PickupDetails,
	ShippingClass,
	ShippingMethod,
	ShippingMethodConfig,
	ShippingMethodType,
	ShippingRateOption,
	ShippingZone,
} from "../../types";
import type { ZoneMatchReason } from "../../shipping/calculate";
import { normalizeShippingShape, type ShippingShape } from "../shipping-shape";
import { duplicateMethodNames, emptyZones, partlyCoveredCountries } from "../shipping-warnings";
import { getCountryName } from "../../data/countries";
import { REGION_TABLE, regionCode, regionLabel, regionName } from "../../data/regions";
import { splitPostcodeEntries } from "../../shipping/postcodes";
import { T } from "../theme";

/** Matches the server's limits in `routes/admin-api.ts`. */
const PICKUP_LIMITS = { location: 300, instructions: 1000, hours: 300 } as const;

const textareaStyle = {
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
} as const;

const METHOD_TYPE_LABELS: Record<ShippingMethodType, string> = {
	flat_rate: "Flat rate",
	free_shipping: "Free shipping",
	local_pickup: "Local pickup",
	weight_based: "Weight-based",
};

export function ShippingPage() {
	const api = usePluginAPI();
	const [data, setData] = useState<ShippingShape | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [currencies, setCurrencies] = useState<string[]>(["USD"]);

	const [editingZone, setEditingZone] = useState<ShippingZone | null>(null);
	const [creatingZone, setCreatingZone] = useState(false);
	/** A new zone's starting country, from a partly covered country's warning. */
	const [newZoneCountry, setNewZoneCountry] = useState<string | null>(null);
	const [editingMethod, setEditingMethod] = useState<{
		zoneId: string;
		method: ShippingMethod | null;
	} | null>(null);
	const [editingClass, setEditingClass] = useState<ShippingClass | null>(null);
	const [creatingClass, setCreatingClass] = useState(false);

	const reload = useCallback(async () => {
		try {
			const [shape, settings] = await Promise.all([
				api.get<ShippingShape>("admin/shipping"),
				api.get<Record<string, unknown>>("admin/settings"),
			]);
			setData(normalizeShippingShape(shape));
			const raw = settings.enabledCurrencies;
			if (Array.isArray(raw) && raw.length > 0) {
				setCurrencies(raw.filter((c): c is string => typeof c === "string"));
			}
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load shipping");
		}
	}, [api]);

	useEffect(() => {
		reload();
	}, [reload]);

	if (error) return <Alert type="error" title="Shipping unavailable">{error}</Alert>;
	if (!data) return <Loading />;

	const methodsByZone = new Map<string, ShippingMethod[]>();
	for (const m of data.methods) {
		const arr = methodsByZone.get(m.zoneId) ?? [];
		arr.push(m);
		methodsByZone.set(m.zoneId, arr);
	}

	async function deleteZone(zone: ShippingZone) {
		const methodCount = methodsByZone.get(zone.id)?.length ?? 0;
		if (methodCount > 0) {
			toast.error(
				"Zone still has methods",
				"Delete or move the methods first.",
			);
			return;
		}
		const ok = await confirm({
			title: "Delete shipping zone?",
			description: `Zone "${zone.name}" will be removed. Customers whose address matched this zone will get another matching zone's options, or none.`,
			confirmLabel: "Delete zone",
			destructive: true,
		});
		if (!ok) return;
		try {
			await api.delete(`admin/shipping/zones/item?id=${encodeURIComponent(zone.id)}`);
			toast.success("Zone deleted");
			await reload();
		} catch (err) {
			toast.error(
				"Delete failed",
				err instanceof Error ? err.message : undefined,
			);
		}
	}

	async function deleteMethod(method: ShippingMethod) {
		const ok = await confirm({
			title: "Delete shipping method?",
			description: `"${method.title}" will no longer be offered at checkout.`,
			confirmLabel: "Delete",
			destructive: true,
		});
		if (!ok) return;
		try {
			await api.delete(`admin/shipping/methods/item?id=${encodeURIComponent(method.id)}`);
			toast.success("Method deleted");
			await reload();
		} catch (err) {
			toast.error(
				"Delete failed",
				err instanceof Error ? err.message : undefined,
			);
		}
	}

	async function deleteClass(cls: ShippingClass) {
		const ok = await confirm({
			title: "Delete shipping class?",
			description: `Class "${cls.name}" (slug: ${cls.slug}) will be removed. Products pointing at this slug will fall back to the default class.`,
			confirmLabel: "Delete class",
			destructive: true,
		});
		if (!ok) return;
		try {
			await api.delete(`admin/shipping/classes/item?id=${encodeURIComponent(cls.id)}`);
			toast.success("Class deleted");
			await reload();
		} catch (err) {
			toast.error(
				"Delete failed",
				err instanceof Error ? err.message : undefined,
			);
		}
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
			<Card title="Zones">
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "center",
						marginBottom: 8,
					}}
				>
					<p style={{ margin: 0, color: T.textMuted, fontSize: "0.9em" }}>
						Zones match customer addresses to a set of available shipping methods.
					</p>
					<Button
						variant="primary"
						onClick={() => {
							setNewZoneCountry(null);
							setCreatingZone(true);
						}}
					>
						Add zone
					</Button>
				</div>
				{data.zones.length === 0 ? (
					<EmptyState
						title="No shipping zones"
						description="Create at least one zone so customers see shipping options at checkout."
						action={
							<Button
								variant="primary"
								onClick={() => {
									setNewZoneCountry(null);
									setCreatingZone(true);
								}}
							>
								Add the first zone
							</Button>
						}
					/>
				) : (
					<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
						<CoverageWarnings
							zones={data.zones}
							onAddCountryZone={(country) => {
								setEditingZone(null);
								setNewZoneCountry(country);
								setCreatingZone(true);
							}}
						/>
						{data.zones.map((zone) => (
							<ZoneCard
								key={zone.id}
								zone={zone}
								methods={methodsByZone.get(zone.id) ?? []}
								onEditZone={() => setEditingZone(zone)}
								onDeleteZone={() => deleteZone(zone)}
								onAddMethod={() =>
									setEditingMethod({ zoneId: zone.id, method: null })
								}
								onEditMethod={(m) =>
									setEditingMethod({ zoneId: zone.id, method: m })
								}
								onDeleteMethod={(m) => deleteMethod(m)}
							/>
						))}
					</div>
				)}
			</Card>

			<CheckAddressCard zones={data.zones} methods={data.methods} />

			<Card title="Shipping classes">
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "center",
						marginBottom: 8,
					}}
				>
					<p style={{ margin: 0, color: T.textMuted, fontSize: "0.9em" }}>
						Classes let you charge different rates for grouped products (e.g.
						"bulky", "hazmat"). Assign a class to a product from the product
						edit screen.
					</p>
					<Button variant="primary" onClick={() => setCreatingClass(true)}>
						Add class
					</Button>
				</div>
				{data.classes.length === 0 ? (
					<EmptyState
						title="No shipping classes"
						description="Classes are optional — skip if all products ship the same way."
					/>
				) : (
					<Table<ShippingClass>
						data={data.classes}
						getRowKey={(c) => c.id}
						columns={[
							{ key: "slug", header: "Slug", render: (c) => <code>{c.slug}</code> },
							{ key: "name", header: "Name", render: (c) => c.name },
							{
								key: "desc",
								header: "Description",
								render: (c) => c.description ?? "—",
							},
							{
								key: "actions",
								header: "",
								render: (c) => (
									<div style={{ display: "flex", gap: 4 }}>
										<Button size="sm" onClick={() => setEditingClass(c)}>
											Edit
										</Button>
										<Button
											size="sm"
											variant="danger"
											onClick={() => deleteClass(c)}
										>
											Delete
										</Button>
									</div>
								),
							},
						]}
					/>
				)}
			</Card>

			{(creatingZone || editingZone) && (
				<ZoneEditor
					key={editingZone?.id ?? `new-zone-${newZoneCountry ?? ""}`}
					initial={editingZone}
					startCountry={editingZone ? null : newZoneCountry}
					onClose={() => {
						setEditingZone(null);
						setCreatingZone(false);
						setNewZoneCountry(null);
					}}
					onSave={async (patch) => {
						try {
							if (editingZone) {
								await api.patch(
									`admin/shipping/zones/item?id=${encodeURIComponent(editingZone.id)}`,
									patch,
								);
								toast.success("Zone updated");
							} else {
								await api.post("admin/shipping/zones", patch);
								toast.success("Zone added");
							}
							setEditingZone(null);
							setCreatingZone(false);
							setNewZoneCountry(null);
							await reload();
						} catch (err) {
							toast.error(
								"Save failed",
								err instanceof Error ? err.message : undefined,
							);
						}
					}}
				/>
			)}

			{editingMethod && (
				<MethodEditor
					key={editingMethod.method?.id ?? `new-method-${editingMethod.zoneId}`}
					zoneId={editingMethod.zoneId}
					zoneName={
						data.zones.find((z) => z.id === editingMethod.zoneId)?.name ??
						"zone"
					}
					initial={editingMethod.method}
					currencies={currencies}
					classes={data.classes}
					onClose={() => setEditingMethod(null)}
					onSave={async (payload) => {
						try {
							if (editingMethod.method) {
								await api.patch(
									`admin/shipping/methods/item?id=${encodeURIComponent(editingMethod.method.id)}`,
									payload,
								);
								toast.success("Method updated");
							} else {
								await api.post("admin/shipping/methods", payload);
								toast.success("Method added");
							}
							setEditingMethod(null);
							await reload();
						} catch (err) {
							toast.error(
								"Save failed",
								err instanceof Error ? err.message : undefined,
							);
						}
					}}
				/>
			)}

			{(creatingClass || editingClass) && (
				<ClassEditor
					key={editingClass?.id ?? "new-class"}
					initial={editingClass}
					onClose={() => {
						setEditingClass(null);
						setCreatingClass(false);
					}}
					onSave={async (patch) => {
						try {
							if (editingClass) {
								await api.patch(
									`admin/shipping/classes/item?id=${encodeURIComponent(editingClass.id)}`,
									patch,
								);
								toast.success("Class updated");
							} else {
								await api.post("admin/shipping/classes", patch);
								toast.success("Class added");
							}
							setEditingClass(null);
							setCreatingClass(false);
							await reload();
						} catch (err) {
							toast.error(
								"Save failed",
								err instanceof Error ? err.message : undefined,
							);
						}
					}}
				/>
			)}
		</div>
	);
}

/**
 * One warning per country that only zones limited by county, postcode or
 * area cover: shoppers elsewhere in it see no shipping options.
 */
export function CoverageWarnings({
	zones,
	onAddCountryZone,
}: {
	zones: ShippingZone[];
	onAddCountryZone: (country: string) => void;
}) {
	const countries = partlyCoveredCountries(zones);
	if (countries.length === 0) return null;
	return (
		<div>
			{countries.map((code) => {
				const country = getCountryName(code);
				return (
					<Alert
						key={code}
						type="warning"
						title={`${country}: only part of the country has shipping`}
					>
						<p style={{ margin: "0 0 8px" }}>
							Shoppers in this country outside the places your zones list see no shipping options.
							Every zone that covers it is limited to a county, postcode or area.
						</p>
						<Button size="sm" onClick={() => onAddCountryZone(code)}>
							Add a zone for the whole country
						</Button>
					</Alert>
				);
			})}
		</div>
	);
}

/** A zone's own set-up warnings: no countries, or two options with one name. */
export function ZoneWarnings({
	zone,
	methods,
}: {
	zone: ShippingZone;
	methods: ShippingMethod[];
}) {
	const empty = emptyZones([zone]).length > 0;
	const duplicates = duplicateMethodNames(methods);
	if (!empty && duplicates.length === 0) return null;
	return (
		<div>
			{empty && (
				<Alert type="warning">
					This zone has no countries, so checkout never uses it. Add the countries it covers.
				</Alert>
			)}
			{duplicates.map((name) => (
				<Alert key={name.toLowerCase()} type="warning">
					More than one of this zone's options is called "{name}", so shoppers can't tell them
					apart. Rename all but one.
				</Alert>
			))}
		</div>
	);
}

function ZoneCard({
	zone,
	methods,
	onEditZone,
	onDeleteZone,
	onAddMethod,
	onEditMethod,
	onDeleteMethod,
}: {
	zone: ShippingZone;
	methods: ShippingMethod[];
	onEditZone: () => void;
	onDeleteZone: () => void;
	onAddMethod: () => void;
	onEditMethod: (method: ShippingMethod) => void;
	onDeleteMethod: (method: ShippingMethod) => void;
}) {
	const covers =
		zone.locations.length === 0
			? "No countries"
			: zone.locations
					.map((l) => {
						const parts: string[] = [];
						if (l.regions && l.regions.length > 0) {
							parts.push(
								l.regions.map((r) => regionName(l.country, regionCode(l.country, r))).join(", "),
							);
						}
						if (l.postcodes && l.postcodes.length > 0) {
							parts.push(`postcodes ${l.postcodes.join(", ")}`);
						}
						if (l.areas && l.areas.length > 0) {
							parts.push(`areas ${l.areas.join(", ")}`);
						}
						return parts.length > 0 ? `${l.country} (${parts.join("; ")})` : l.country;
					})
					.join(", ");

	return (
		<div
			style={{
				border: `1px solid ${T.hairline}`,
				borderRadius: 6,
				padding: 12,
				background: T.surfaceSunken,
			}}
		>
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					alignItems: "flex-start",
					gap: 12,
				}}
			>
				<div>
					<div style={{ fontWeight: 600 }}>{zone.name}</div>
					<div style={{ color: T.textMuted, fontSize: "0.85em" }}>{covers}</div>
				</div>
				<div style={{ display: "flex", gap: 4 }}>
					<Button size="sm" onClick={onEditZone}>
						Edit zone
					</Button>
					<Button size="sm" variant="danger" onClick={onDeleteZone}>
						Delete
					</Button>
				</div>
			</div>

			<ZoneWarnings zone={zone} methods={methods} />

			<div style={{ marginTop: 12 }}>
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "center",
						marginBottom: 4,
					}}
				>
					<strong style={{ fontSize: "0.9em" }}>
						Methods ({methods.length})
					</strong>
					<Button size="sm" onClick={onAddMethod}>
						Add method
					</Button>
				</div>
				{methods.length === 0 ? (
					<p style={{ color: T.textMuted, fontSize: "0.85em", margin: "4px 0 0" }}>
						No methods yet — customers in this zone won't see any shipping
						options.
					</p>
				) : (
					<Table<ShippingMethod>
						data={methods}
						getRowKey={(m) => m.id}
						columns={[
							{
								key: "title",
								header: "Title",
								render: (m) => (
									<span>
										{m.title}
										{!m.enabled && (
											<span
												style={{
													color: T.textSubtle,
													fontSize: "0.8em",
													marginLeft: 6,
												}}
											>
												(disabled)
											</span>
										)}
									</span>
								),
							},
							{
								key: "type",
								header: "Type",
								render: (m) => METHOD_TYPE_LABELS[m.type],
							},
							{
								key: "cost",
								header: "Cost",
								render: (m) => <MethodCostSummary method={m} />,
							},
							{
								key: "actions",
								header: "",
								render: (m) => (
									<div style={{ display: "flex", gap: 4 }}>
										<Button size="sm" onClick={() => onEditMethod(m)}>
											Edit
										</Button>
										<Button
											size="sm"
											variant="danger"
											onClick={() => onDeleteMethod(m)}
										>
											Delete
										</Button>
									</div>
								),
							},
						]}
					/>
				)}
			</div>
		</div>
	);
}

function MethodCostSummary({ method }: { method: ShippingMethod }) {
	const c = method.config;
	switch (c.type) {
		case "flat_rate":
			return <MoneyMinor amount={c.amount.amount} currency={c.amount.currency} />;
		case "free_shipping":
			if (c.minimumAmount)
				return (
					<span>
						Free over{" "}
						<MoneyMinor
							amount={c.minimumAmount.amount}
							currency={c.minimumAmount.currency}
						/>
					</span>
				);
			return <span>Free</span>;
		case "local_pickup":
			if (c.amount)
				return <MoneyMinor amount={c.amount.amount} currency={c.amount.currency} />;
			return <span>Free pickup</span>;
		case "weight_based":
			return (
				<span>
					<MoneyMinor amount={c.base.amount} currency={c.base.currency} /> +
					{c.perGram}/g
				</span>
			);
	}
}

// ────────────────────────────────────────────────────────────────────────────
// Zone editor
// ────────────────────────────────────────────────────────────────────────────

export function ZoneEditor({
	initial,
	startCountry = null,
	onClose,
	onSave,
}: {
	initial: ShippingZone | null;
	/** For a new zone: the one country it starts with, named after it. */
	startCountry?: string | null;
	onClose: () => void;
	onSave: (patch: Partial<ShippingZone>) => Promise<void>;
}) {
	const countryOpts = useMemo(() => countryOptions(), []);
	const [name, setName] = useState(
		initial?.name ?? (startCountry ? getCountryName(startCountry) : ""),
	);
	const [countries, setCountries] = useState<string[]>(
		initial?.locations.map((l) => l.country) ?? (startCountry ? [startCountry] : []),
	);
	// Region codes by country. Empty means the whole country.
	const [regions, setRegions] = useState<Record<string, string[]>>(() =>
		// As codes, so a region saved as "Lagos" or "NG-LA" opens as the Lagos chip.
		Object.fromEntries(
			initial?.locations.map((l) => [
				l.country,
				[...new Set((l.regions ?? []).map((r) => regionCode(l.country, r)))],
			]) ?? [],
		),
	);
	// Typed codes for countries without named regions, kept as typed.
	const [regionText, setRegionText] = useState<Record<string, string>>(() =>
		Object.fromEntries(
			initial?.locations.map((l) => [l.country, (l.regions ?? []).join(", ")]) ?? [],
		),
	);
	const regionsFor = (country: string): string[] =>
		REGION_TABLE[country]
			? (regions[country] ?? [])
			: (regionText[country] ?? "")
					.split(",")
					.map((r) => r.trim())
					.filter(Boolean);
	// Postcode prefixes and ranges by country, as typed. The server checks
	// and normalises them.
	const [postcodeText, setPostcodeText] = useState<Record<string, string>>(() =>
		Object.fromEntries(
			initial?.locations.map((l) => [l.country, (l.postcodes ?? []).join(", ")]) ?? [],
		),
	);
	const postcodesFor = (country: string): string[] =>
		splitPostcodeEntries(postcodeText[country] ?? "");
	// Delivery areas by country, as typed. The server checks and tidies them.
	const [areaText, setAreaText] = useState<Record<string, string>>(() =>
		Object.fromEntries(
			initial?.locations.map((l) => [l.country, (l.areas ?? []).join(", ")]) ?? [],
		),
	);
	const areasFor = (country: string): string[] =>
		(areaText[country] ?? "")
			.split(/[,\n]/)
			.map((a) => a.trim())
			.filter(Boolean);
	const [order, setOrder] = useState<number | null>(initial?.order ?? 0);
	const [saving, setSaving] = useState(false);

	const valid = name.trim().length > 0 && typeof order === "number";

	return (
		<EditorShell
			title={initial ? "Edit zone" : "Add zone"}
			onClose={onClose}
			saving={saving}
			canSave={valid}
			onSave={async () => {
				if (!valid) return;
				setSaving(true);
				try {
					await onSave({
						name: name.trim(),
						locations: countries.map((c) => {
							const codes = regionsFor(c);
							const postcodes = postcodesFor(c);
							const areas = areasFor(c);
							return {
								country: c as ShippingZone["locations"][number]["country"],
								...(codes.length > 0 ? { regions: codes } : {}),
								...(postcodes.length > 0 ? { postcodes } : {}),
								...(areas.length > 0 ? { areas } : {}),
							};
						}),
						order: order ?? 0,
					});
				} finally {
					setSaving(false);
				}
			}}
		>
			<FormField label="Name">
				<Input
					value={name}
					onChange={(e) => setName(e.currentTarget.value)}
					placeholder="e.g. United States"
					disabled={saving}
				/>
			</FormField>
			<FormField
				label="Countries"
				description="The countries this zone covers. A zone with none matches no address."
			>
				<MultiSelect
					value={countries}
					onChange={setCountries}
					options={countryOpts}
					disabled={saving}
					placeholder="Add country…"
				/>
			</FormField>
			{countries.map((country) => {
				const table = REGION_TABLE[country];
				const label = `${regionLabel(country)} in ${getCountryName(country)}`;
				const description =
					`Optional. Leave empty to cover the whole country. When a zone lists some, checkout asks customers in ${getCountryName(country)} for their ${regionLabel(country).toLowerCase()}.`;
				const fieldId = `zone-regions-${country}`;
				return (
					<FormField key={country} label={label} description={description} htmlFor={fieldId}>
						{table ? (
							<MultiSelect
								id={fieldId}
								value={regions[country] ?? []}
								onChange={(next) => setRegions((prev) => ({ ...prev, [country]: next }))}
								options={table.regions.map((r) => ({
									value: r.code,
									label: r.name,
									hint: `${country}-${r.code}`,
								}))}
								disabled={saving}
								placeholder={`Add ${regionLabel(country).toLowerCase()}…`}
							/>
						) : (
							<Input
								id={fieldId}
								value={regionText[country] ?? ""}
								onChange={(e) => {
									const text = e.currentTarget.value;
									setRegionText((prev) => ({ ...prev, [country]: text }));
								}}
								placeholder="Region codes, separated by commas"
								disabled={saving}
							/>
						)}
					</FormField>
				);
			})}
			{countries.map((country) => (
				<FormField
					key={country}
					label={`Postcodes in ${getCountryName(country)}`}
					description={
						"Optional. Prefixes (00100, SW1), ranges (1000-1999) or an outward code with a space after it (\"SW1 \" leaves out SW10), separated by commas or new lines. " +
						"Only customers whose postcode matches get this zone's rates; the rest fall back to a zone without postcodes."
					}
					htmlFor={`zone-postcodes-${country}`}
				>
					<textarea
						id={`zone-postcodes-${country}`}
						value={postcodeText[country] ?? ""}
						onChange={(e) => {
							const text = e.currentTarget.value;
							setPostcodeText((prev) => ({ ...prev, [country]: text }));
						}}
						rows={2}
						placeholder="e.g. 1000-1999, 2600"
						disabled={saving}
						style={textareaStyle}
					/>
				</FormField>
			))}
			{countries.map((country) => (
				<FormField
					key={country}
					label={`Areas in ${getCountryName(country)}`}
					description={
						"Optional. Towns, districts or estates you deliver to (Westlands, Kilimani), separated by commas or new lines. " +
						"Checkout offers them in an Area list, with \"Somewhere else\" for the rest. An area match comes before a postcode, region or country-wide one."
					}
					htmlFor={`zone-areas-${country}`}
				>
					<textarea
						id={`zone-areas-${country}`}
						value={areaText[country] ?? ""}
						onChange={(e) => {
							const text = e.currentTarget.value;
							setAreaText((prev) => ({ ...prev, [country]: text }));
						}}
						rows={2}
						placeholder="e.g. Westlands, Kilimani"
						disabled={saving}
						style={textareaStyle}
					/>
				</FormField>
			))}
			<FormField
				label="Order"
				description="Lower numbers are evaluated first. Use this when zones overlap."
			>
				<NumberInput
					value={order}
					onChange={(v) => setOrder(v ?? 0)}
					min={0}
					max={1000}
					step={1}
					disabled={saving}
				/>
			</FormField>
		</EditorShell>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Check an address — which zone and rates a shopper would get
// ────────────────────────────────────────────────────────────────────────────

interface AddressCheck {
	zone: { id: string; name: string } | null;
	reason: ZoneMatchReason | null;
	currencies: Array<{ currency: string; options: ShippingRateOption[] }>;
}

const REASON_TEXT: Record<ZoneMatchReason, string> = {
	area: "it lists this area",
	postcode: "it lists this postcode",
	region: "it lists this region",
	country: "it covers the whole country",
};

/**
 * Read-only: asks `admin/shipping/check`, which runs checkout's own zone
 * matching and rate calculation for the address.
 */
function CheckAddressCard({
	zones,
	methods,
}: {
	zones: ShippingZone[];
	methods: ShippingMethod[];
}) {
	const api = usePluginAPI();
	const countryOpts = useMemo(() => countryOptions(), []);
	const firstCountry = zones.flatMap((z) => z.locations.map((l) => l.country))[0] ?? null;
	const [country, setCountry] = useState<string | null>(firstCountry);
	const [region, setRegion] = useState("");
	const [area, setArea] = useState("");
	const [postalCode, setPostalCode] = useState("");
	const [result, setResult] = useState<AddressCheck | null>(null);
	const [checking, setChecking] = useState(false);
	const ids = useId();
	const table = country ? REGION_TABLE[country] : undefined;
	// Priced for an empty basket, these show only their base price.
	const weightBased = useMemo(
		() => new Set(methods.filter((m) => m.type === "weight_based").map((m) => m.id)),
		[methods],
	);
	// A result is for the address it was asked for: editing clears it.
	const edit =
		<T,>(set: (value: T) => void) =>
		(value: T) => {
			set(value);
			setResult(null);
		};

	async function check(event: FormEvent) {
		event.preventDefault();
		if (!country) return;
		setChecking(true);
		try {
			setResult(
				await api.post<AddressCheck>("admin/shipping/check", {
					country,
					region,
					area,
					postalCode,
				}),
			);
		} catch (err) {
			setResult(null);
			toast.error("Check failed", err instanceof Error ? err.message : undefined);
		} finally {
			setChecking(false);
		}
	}

	return (
		<Card title="Check an address">
			<form onSubmit={check}>
				<p style={{ margin: "0 0 8px", color: T.textMuted, fontSize: "0.9em" }}>
					See which zone an address gets, why, and the options a shopper there would be offered in
					each currency. Nothing is saved.
				</p>
				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
						gap: 8,
					}}
				>
					<FormField label="Country" htmlFor={`${ids}-country`}>
						<Combobox
							id={`${ids}-country`}
							value={country}
							onChange={(next) => {
								edit(setCountry)(next);
								setRegion("");
							}}
							options={countryOpts}
							placeholder="Choose a country…"
						/>
					</FormField>
					<FormField label={country ? regionLabel(country) : "Region"} htmlFor={`${ids}-region`}>
						{table ? (
							<Select
								id={`${ids}-region`}
								value={region}
								onChange={(e) => edit(setRegion)(e.currentTarget.value)}
							>
								<option value="">Elsewhere / not given</option>
								{table.regions.map((r) => (
									<option key={r.code} value={r.code}>
										{r.name}
									</option>
								))}
							</Select>
						) : (
							<Input
								id={`${ids}-region`}
								value={region}
								onChange={(e) => edit(setRegion)(e.currentTarget.value)}
								maxLength={64}
								placeholder="Code, optional"
							/>
						)}
					</FormField>
					<FormField label="Area" htmlFor={`${ids}-area`}>
						<Input
							id={`${ids}-area`}
							value={area}
							onChange={(e) => edit(setArea)(e.currentTarget.value)}
							maxLength={80}
							placeholder="e.g. Westlands, optional"
						/>
					</FormField>
					<FormField label="Postcode" htmlFor={`${ids}-postcode`}>
						<Input
							id={`${ids}-postcode`}
							value={postalCode}
							onChange={(e) => edit(setPostalCode)(e.currentTarget.value)}
							maxLength={16}
							placeholder="Optional"
						/>
					</FormField>
				</div>
				<Button type="submit" variant="primary" disabled={!country || checking}>
					{checking ? "Checking…" : "Check"}
				</Button>
			</form>
			<div aria-live="polite" style={{ marginTop: result ? 12 : 0 }}>
				{result &&
					(result.zone && result.reason ? (
						<>
							<p style={{ margin: "0 0 8px" }}>
								Zone <strong>{result.zone.name}</strong>, because {REASON_TEXT[result.reason]}.
							</p>
							{result.currencies.map((c) => (
								<div key={c.currency} style={{ marginBottom: 8 }}>
									<strong style={{ fontSize: "0.9em" }}>{c.currency}</strong>
									{c.options.length === 0 ? (
										<p style={{ margin: "2px 0 0", color: T.textMuted, fontSize: "0.85em" }}>
											No method has a price in {c.currency}, so shoppers paying in it see no
											options.
										</p>
									) : (
										<ul style={{ margin: "2px 0 0", paddingLeft: 18 }}>
											{c.options.map((o) => (
												<li key={o.methodId}>
													{o.label}: {weightBased.has(o.methodId) ? "from " : ""}
													<MoneyMinor amount={o.amount.amount} currency={o.amount.currency} />
													{weightBased.has(o.methodId) ? ", plus the weight charge" : ""}
												</li>
											))}
										</ul>
									)}
								</div>
							))}
							<p style={{ margin: 0, color: T.textMuted, fontSize: "0.85em" }}>
								Prices are for an empty basket: weight-based rates show their base price, and free
								shipping with a minimum order isn't listed.
							</p>
						</>
					) : (
						<p style={{ margin: 0 }}>
							No zone matches this address, so a shopper there sees no shipping options.
						</p>
					))}
			</div>
		</Card>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Method editor — polymorphic config sub-form
// ────────────────────────────────────────────────────────────────────────────

function MethodEditor({
	zoneId,
	zoneName,
	initial,
	currencies,
	classes,
	onClose,
	onSave,
}: {
	zoneId: string;
	zoneName: string;
	initial: ShippingMethod | null;
	currencies: string[];
	classes: ShippingClass[];
	onClose: () => void;
	onSave: (payload: Partial<ShippingMethod>) => Promise<void>;
}) {
	const currencyOpts = useMemo(() => currencyOptions(currencies), [currencies]);
	const defaultCurrency = currencies[0] ?? "USD";

	const [title, setTitle] = useState(initial?.title ?? "Standard shipping");
	const [type, setType] = useState<ShippingMethodType>(
		initial?.type ?? "flat_rate",
	);
	const [enabled, setEnabled] = useState(initial?.enabled ?? true);
	const [payOnDelivery, setPayOnDelivery] = useState(initial?.payOnDelivery ?? false);
	const [order, setOrder] = useState<number | null>(initial?.order ?? 0);

	// Flat rate
	const flatInitial =
		initial?.config.type === "flat_rate" ? initial.config : null;
	const [flatCurrency, setFlatCurrency] = useState<string | null>(
		flatInitial?.amount.currency ?? defaultCurrency,
	);
	const [flatAmount, setFlatAmount] = useState<number | null>(
		flatInitial ? flatInitial.amount.amount : 0,
	);
	const [classRates, setClassRates] = useState<
		Record<string, number | null>
	>(() => {
		const out: Record<string, number | null> = {};
		for (const cls of classes) {
			out[cls.slug] = flatInitial?.shippingClassRates?.[cls.slug]?.amount ?? null;
		}
		return out;
	});

	// Free shipping
	const freeInitial =
		initial?.config.type === "free_shipping" ? initial.config : null;
	const [freeMinEnabled, setFreeMinEnabled] = useState(
		Boolean(freeInitial?.minimumAmount),
	);
	const [freeMinCurrency, setFreeMinCurrency] = useState<string | null>(
		freeInitial?.minimumAmount?.currency ?? defaultCurrency,
	);
	const [freeMinAmount, setFreeMinAmount] = useState<number | null>(
		freeInitial?.minimumAmount?.amount ?? 0,
	);
	const [freeRequiresCoupon, setFreeRequiresCoupon] = useState(
		freeInitial?.requiresCoupon ?? false,
	);

	// Local pickup
	const pickupInitial =
		initial?.config.type === "local_pickup" ? initial.config : null;
	const [pickupHasCost, setPickupHasCost] = useState(
		Boolean(pickupInitial?.amount),
	);
	const [pickupCurrency, setPickupCurrency] = useState<string | null>(
		pickupInitial?.amount?.currency ?? defaultCurrency,
	);
	const [pickupAmount, setPickupAmount] = useState<number | null>(
		pickupInitial?.amount?.amount ?? 0,
	);
	const [pickupLocation, setPickupLocation] = useState(pickupInitial?.pickup?.location ?? "");
	const [pickupInstructions, setPickupInstructions] = useState(
		pickupInitial?.pickup?.instructions ?? "",
	);
	const [pickupHours, setPickupHours] = useState(pickupInitial?.pickup?.hours ?? "");
	const pickupIds = {
		location: useId(),
		instructions: useId(),
		hours: useId(),
	};

	// Weight-based
	const weightInitial =
		initial?.config.type === "weight_based" ? initial.config : null;
	const [weightCurrency, setWeightCurrency] = useState<string | null>(
		weightInitial?.currency ?? defaultCurrency,
	);
	const [weightBase, setWeightBase] = useState<number | null>(
		weightInitial?.base.amount ?? 0,
	);
	const [weightPerGram, setWeightPerGram] = useState<number | null>(
		weightInitial?.perGram ?? 0,
	);

	const [saving, setSaving] = useState(false);

	const config = buildConfig();

	function buildConfig(): ShippingMethodConfig | null {
		switch (type) {
			case "flat_rate": {
				if (!flatCurrency || typeof flatAmount !== "number") return null;
				const overrides: Record<string, { amount: number; currency: string }> = {};
				for (const [slug, amt] of Object.entries(classRates)) {
					if (typeof amt === "number" && amt > 0) {
						overrides[slug] = { amount: amt, currency: flatCurrency };
					}
				}
				return {
					type: "flat_rate",
					amount: { amount: flatAmount, currency: flatCurrency },
					...(Object.keys(overrides).length > 0
						? { shippingClassRates: overrides }
						: {}),
				};
			}
			case "free_shipping": {
				if (
					freeMinEnabled &&
					(!freeMinCurrency || typeof freeMinAmount !== "number")
				)
					return null;
				return {
					type: "free_shipping",
					...(freeMinEnabled && freeMinCurrency && typeof freeMinAmount === "number"
						? {
								minimumAmount: {
									amount: freeMinAmount,
									currency: freeMinCurrency,
								},
							}
						: {}),
					...(freeRequiresCoupon ? { requiresCoupon: true } : {}),
				};
			}
			case "local_pickup": {
				const pickup: PickupDetails = {};
				if (pickupLocation.trim()) pickup.location = pickupLocation.trim();
				if (pickupInstructions.trim()) pickup.instructions = pickupInstructions.trim();
				if (pickupHours.trim()) pickup.hours = pickupHours.trim();
				const details = Object.keys(pickup).length > 0 ? { pickup } : {};
				if (!pickupHasCost) return { type: "local_pickup", ...details };
				if (!pickupCurrency || typeof pickupAmount !== "number") return null;
				return {
					type: "local_pickup",
					amount: { amount: pickupAmount, currency: pickupCurrency },
					...details,
				};
			}
			case "weight_based": {
				if (
					!weightCurrency ||
					typeof weightBase !== "number" ||
					typeof weightPerGram !== "number"
				)
					return null;
				return {
					type: "weight_based",
					currency: weightCurrency,
					base: { amount: weightBase, currency: weightCurrency },
					perGram: weightPerGram,
				};
			}
		}
	}

	const valid = title.trim().length > 0 && config !== null;

	return (
		<EditorShell
			title={
				initial
					? `Edit method — ${zoneName}`
					: `Add method — ${zoneName}`
			}
			onClose={onClose}
			saving={saving}
			canSave={valid}
			onSave={async () => {
				if (!valid || !config) return;
				setSaving(true);
				try {
					await onSave({
						zoneId,
						title: title.trim(),
						type,
						enabled,
						order: order ?? 0,
						config,
						payOnDelivery,
					});
				} finally {
					setSaving(false);
				}
			}}
		>
			<FormField label="Title">
				<Input
					value={title}
					onChange={(e) => setTitle(e.currentTarget.value)}
					placeholder="Shown to customers at checkout"
					disabled={saving}
				/>
			</FormField>
			<FormField label="Type">
				<Select
					value={type}
					options={(
						["flat_rate", "free_shipping", "local_pickup", "weight_based"] as const
					).map((t) => ({ value: t, label: METHOD_TYPE_LABELS[t] }))}
					onChange={(e) =>
						setType(e.currentTarget.value as ShippingMethodType)
					}
					disabled={saving}
				/>
			</FormField>

			{type === "flat_rate" && (
				<>
					<FormField label="Currency">
						<Combobox
							value={flatCurrency}
							onChange={setFlatCurrency}
							options={currencyOpts}
							disabled={saving}
						/>
					</FormField>
					<FormField label="Amount (in minor units)" description="USD cents, GBP pence, JPY yen.">
						<NumberInput
							value={flatAmount}
							onChange={(v) => setFlatAmount(v ?? 0)}
							min={0}
							step={1}
							disabled={saving}
						/>
					</FormField>
					{classes.length > 0 && (
						<FormField
							label="Per-class overrides"
							description="Leave blank to use the amount above. Overrides use the same currency."
						>
							<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
								{classes.map((cls) => (
									<div
										key={cls.id}
										style={{
											display: "grid",
											gridTemplateColumns: "1fr 160px",
											gap: 8,
											alignItems: "center",
										}}
									>
										<span>
											<strong>{cls.name}</strong>{" "}
											<code style={{ color: T.textMuted }}>{cls.slug}</code>
										</span>
										<NumberInput
											value={classRates[cls.slug] ?? null}
											onChange={(v) =>
												setClassRates((prev) => ({
													...prev,
													[cls.slug]: v ?? null,
												}))
											}
											min={0}
											step={1}
											placeholder="inherit"
											disabled={saving}
										/>
									</div>
								))}
							</div>
						</FormField>
					)}
				</>
			)}

			{type === "free_shipping" && (
				<>
					<Toggle
						label="Require minimum order value"
						checked={freeMinEnabled}
						onChange={setFreeMinEnabled}
						disabled={saving}
					/>
					{freeMinEnabled && (
						<>
							<FormField label="Minimum currency">
								<Combobox
									value={freeMinCurrency}
									onChange={setFreeMinCurrency}
									options={currencyOpts}
									disabled={saving}
								/>
							</FormField>
							<FormField label="Minimum amount (minor units)">
								<NumberInput
									value={freeMinAmount}
									onChange={(v) => setFreeMinAmount(v ?? 0)}
									min={0}
									step={1}
									disabled={saving}
								/>
							</FormField>
						</>
					)}
					<Toggle
						label="Requires a coupon"
						checked={freeRequiresCoupon}
						onChange={setFreeRequiresCoupon}
						disabled={saving}
					/>
				</>
			)}

			{type === "local_pickup" && (
				<>
					<Toggle
						label="Charge for pickup"
						checked={pickupHasCost}
						onChange={setPickupHasCost}
						disabled={saving}
					/>
					{pickupHasCost && (
						<>
							<FormField label="Currency">
								<Combobox
									value={pickupCurrency}
									onChange={setPickupCurrency}
									options={currencyOpts}
									disabled={saving}
								/>
							</FormField>
							<FormField label="Amount (minor units)">
								<NumberInput
									value={pickupAmount}
									onChange={(v) => setPickupAmount(v ?? 0)}
									min={0}
									step={1}
									disabled={saving}
								/>
							</FormField>
						</>
					)}
					<FormField
						label="Pickup location"
						htmlFor={pickupIds.location}
						description="The address shoppers collect from. Shown at checkout and on the order. Offered to every address this zone covers, even where a narrower zone sets the delivery rates."
					>
						<textarea
							id={pickupIds.location}
							value={pickupLocation}
							onChange={(e) => setPickupLocation(e.currentTarget.value)}
							maxLength={PICKUP_LIMITS.location}
							rows={2}
							placeholder="Shop 4, Example Plaza, Moi Avenue, Nairobi"
							disabled={saving}
							style={textareaStyle}
						/>
					</FormField>
					<FormField label="Opening hours" htmlFor={pickupIds.hours}>
						<Input
							id={pickupIds.hours}
							value={pickupHours}
							onChange={(e) => setPickupHours(e.currentTarget.value)}
							maxLength={PICKUP_LIMITS.hours}
							placeholder="Mon–Sat, 9am–5pm"
							disabled={saving}
						/>
					</FormField>
					<FormField
						label="Directions or instructions"
						htmlFor={pickupIds.instructions}
						description="Optional. For example, where to park or who to ask for."
					>
						<textarea
							id={pickupIds.instructions}
							value={pickupInstructions}
							onChange={(e) => setPickupInstructions(e.currentTarget.value)}
							maxLength={PICKUP_LIMITS.instructions}
							rows={3}
							placeholder="Ask at the front desk and bring your order number."
							disabled={saving}
							style={textareaStyle}
						/>
					</FormField>
				</>
			)}

			{type === "weight_based" && (
				<>
					<FormField label="Currency">
						<Combobox
							value={weightCurrency}
							onChange={setWeightCurrency}
							options={currencyOpts}
							disabled={saving}
						/>
					</FormField>
					<FormField label="Base amount (minor units)">
						<NumberInput
							value={weightBase}
							onChange={(v) => setWeightBase(v ?? 0)}
							min={0}
							step={1}
							disabled={saving}
						/>
					</FormField>
					<FormField
						label="Per-gram rate (minor units / gram)"
						description="E.g. 2 means 2 cents per gram of total cart weight."
					>
						<NumberInput
							value={weightPerGram}
							onChange={(v) => setWeightPerGram(v ?? 0)}
							min={0}
							step={0.01}
							disabled={saving}
						/>
					</FormField>
				</>
			)}

			<FormField label="Display order" description="Lower numbers show higher in the checkout list.">
				<NumberInput
					value={order}
					onChange={(v) => setOrder(v ?? 0)}
					min={0}
					max={1000}
					step={1}
					disabled={saving}
				/>
			</FormField>
			<FormField
				label="Payment"
				description="The shopper may pay whoever hands the order over. Such an order starts unpaid, and marking it completed records the payment. Offered on hosted checkout, for carts without downloads, subscriptions or vendors' items. Not with Stripe Tax."
			>
				<Toggle
					label="Allow pay on delivery"
					checked={payOnDelivery}
					onChange={setPayOnDelivery}
					disabled={saving}
				/>
			</FormField>
			<Toggle
				label="Enabled"
				checked={enabled}
				onChange={setEnabled}
				disabled={saving}
			/>
		</EditorShell>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Class editor
// ────────────────────────────────────────────────────────────────────────────

function ClassEditor({
	initial,
	onClose,
	onSave,
}: {
	initial: ShippingClass | null;
	onClose: () => void;
	onSave: (patch: Partial<ShippingClass>) => Promise<void>;
}) {
	const [slug, setSlug] = useState(initial?.slug ?? "");
	const [name, setName] = useState(initial?.name ?? "");
	const [description, setDescription] = useState(initial?.description ?? "");
	const [saving, setSaving] = useState(false);

	const slugValid = /^[a-z0-9][a-z0-9-_]*$/i.test(slug.trim());
	const valid = slugValid && name.trim().length > 0;

	return (
		<EditorShell
			title={initial ? "Edit class" : "Add class"}
			onClose={onClose}
			saving={saving}
			canSave={valid}
			onSave={async () => {
				if (!valid) return;
				setSaving(true);
				try {
					await onSave({
						slug: slug.trim().toLowerCase(),
						name: name.trim(),
						...(description.trim() ? { description: description.trim() } : {}),
					});
				} finally {
					setSaving(false);
				}
			}}
		>
			<FormField
				label="Slug"
				description="Unique, lowercase identifier used on product records. Changing this will orphan products pointing at the old slug."
			>
				<Input
					value={slug}
					onChange={(e) => setSlug(e.currentTarget.value)}
					placeholder="e.g. bulky"
					disabled={saving || Boolean(initial)}
				/>
			</FormField>
			<FormField label="Name">
				<Input
					value={name}
					onChange={(e) => setName(e.currentTarget.value)}
					placeholder="Display name"
					disabled={saving}
				/>
			</FormField>
			<FormField label="Description">
				<Input
					value={description}
					onChange={(e) => setDescription(e.currentTarget.value)}
					placeholder="Optional notes"
					disabled={saving}
				/>
			</FormField>
		</EditorShell>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Shared modal shell
// ────────────────────────────────────────────────────────────────────────────

function EditorShell({
	title,
	children,
	onClose,
	onSave,
	saving,
	canSave,
}: {
	title: string;
	children: React.ReactNode;
	onClose: () => void;
	onSave: () => void | Promise<void>;
	saving: boolean;
	canSave: boolean;
}) {
	return (
		<div
			role="dialog"
			aria-modal="true"
			style={{
				position: "fixed",
				inset: 0,
				background: T.scrim,
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				zIndex: 9999,
				padding: 16,
			}}
			onClick={onClose}
		>
			<div
				onClick={(e) => e.stopPropagation()}
				style={{
					background: T.surface,
					border: `1px solid ${T.border}`,
					borderRadius: 8,
					maxWidth: 560,
					width: "100%",
					padding: "20px 24px",
					maxHeight: "90vh",
					overflowY: "auto",
				}}
			>
				<h2 style={{ margin: "0 0 12px" }}>{title}</h2>
				{children}
				<div
					style={{
						display: "flex",
						justifyContent: "flex-end",
						gap: 8,
						marginTop: 16,
					}}
				>
					<Button variant="secondary" onClick={onClose} disabled={saving}>
						Cancel
					</Button>
					<Button
						variant="primary"
						disabled={!canSave || saving}
						onClick={onSave}
					>
						{saving ? "Saving…" : "Save"}
					</Button>
				</div>
			</div>
		</div>
	);
}
