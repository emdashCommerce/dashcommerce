/**
 * Product variants admin page — CRUD for size/colour (and any other
 * option) rows on a variable product. Products themselves live in the
 * host content collection; this page edits `product_variants` storage.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { PriceMap, ProductVariant } from "../../types";
import { PriceMapInput } from "../fields/PriceMapInput";
import {
	Alert,
	Button,
	Card,
	Combobox,
	FormField,
	Input,
	Loading,
	NumberInput,
	Table,
	Toggle,
	confirm,
	toast,
	usePluginAPI,
} from "../kit";
import { T } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { StatusBadge } from "../ui/StatusBadge";

interface AdminProductListItem {
	id: string;
	slug?: string;
	title: string;
	type: string;
	sku: string;
}

type AttrRow = { id: string; key: string; value: string };

function newAttrRow(key = "", value = ""): AttrRow {
	return { id: crypto.randomUUID(), key, value };
}

function attributesToRows(attrs: Record<string, string> | undefined): AttrRow[] {
	const entries = Object.entries(attrs ?? {});
	if (entries.length === 0) return [newAttrRow("Size", "")];
	return entries.map(([key, value]) => newAttrRow(key, value));
}

function rowsToAttributes(rows: AttrRow[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (const row of rows) {
		const k = row.key.trim();
		const v = row.value.trim();
		if (k && v) out[k] = v;
	}
	return out;
}

function formatAttrs(attrs: Record<string, string>): string {
	const parts = Object.entries(attrs).map(([k, v]) => `${k}: ${v}`);
	return parts.length > 0 ? parts.join(" · ") : "—";
}

export function VariantsPage() {
	const api = usePluginAPI();
	const [products, setProducts] = useState<AdminProductListItem[] | null>(null);
	const [productId, setProductId] = useState<string | null>(null);
	const [variants, setVariants] = useState<ProductVariant[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [editing, setEditing] = useState<ProductVariant | null>(null);
	const [creating, setCreating] = useState(false);

	const loadProducts = useCallback(async () => {
		try {
			const res = await api.get<{ items: AdminProductListItem[] }>("admin/products");
			setProducts(res.items ?? []);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load products");
		}
	}, [api]);

	const loadVariants = useCallback(
		async (id: string) => {
			setVariants(null);
			try {
				const res = await api.get<{ items: ProductVariant[] }>("admin/variants", {
					productId: id,
				});
				setVariants(res.items ?? []);
				setError(null);
			} catch (err) {
				setError(err instanceof Error ? err.message : "Could not load variants");
				setVariants([]);
			}
		},
		[api],
	);

	useEffect(() => {
		void loadProducts();
	}, [loadProducts]);

	useEffect(() => {
		if (productId) void loadVariants(productId);
		else setVariants(null);
	}, [productId, loadVariants]);

	const selected = products?.find((p) => p.id === productId) ?? null;
	const productOptions = useMemo(
		() =>
			(products ?? []).map((p) => ({
				value: p.id,
				label: p.title || p.sku || p.id,
				hint: p.type === "variable" ? p.sku : `${p.type} · ${p.sku}`,
			})),
		[products],
	);

	if (error && !products) {
		return (
			<Alert type="error" title="Variants unavailable">
				{error}
			</Alert>
		);
	}
	if (!products) return <Loading />;

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
			<Card title="Variants">
				<FormField
					label="Product"
					description="Pick a product, then add a row per size/colour combination. Shoppers choose these on the product page."
				>
					<Combobox
						value={productId}
						onChange={setProductId}
						options={productOptions}
						placeholder="Select a product"
						allowClear
					/>
				</FormField>
				{selected && selected.type !== "variable" && (
					<div style={{ margin: "8px 0 12px" }}>
						<Alert type="warning" title="This product is not Variable">
							The cart only requires a chosen variant when the product type is Variable. Change the
							type in the product editor so shoppers can buy a size or colour.
						</Alert>
					</div>
				)}
				{!productId ? (
					<EmptyState
						title="Select a product"
						description="Variants belong to a product. Choose one above to list or create them."
					/>
				) : variants === null ? (
					<Loading />
				) : (
					<>
						<div
							style={{
								display: "flex",
								justifyContent: "flex-end",
								marginBottom: 8,
							}}
						>
							<Button variant="primary" onClick={() => setCreating(true)}>
								New variant
							</Button>
						</div>
						{variants.length === 0 ? (
							<EmptyState
								title="No variants yet"
								description="Add a variant for each buyable combination (for example Size M / Colour black)."
								action={
									<Button variant="primary" onClick={() => setCreating(true)}>
										Create first variant
									</Button>
								}
							/>
						) : (
							<Table<ProductVariant>
								data={variants}
								getRowKey={(v) => v.id}
								columns={[
									{
										key: "sku",
										header: "SKU",
										render: (v) => <code>{v.sku}</code>,
									},
									{
										key: "attributes",
										header: "Options",
										render: (v) => formatAttrs(v.attributes),
									},
									{
										key: "stock",
										header: "Stock",
										render: (v) => (v.stockQuantity === null ? "Not tracked" : v.stockQuantity),
									},
									{
										key: "status",
										header: "Status",
										render: (v) => <StatusBadge status={v.isActive ? "active" : "inactive"} />,
									},
									{
										key: "actions",
										header: "",
										render: (v) => (
											<div style={{ display: "flex", gap: 4 }}>
												<Button size="sm" onClick={() => setEditing(v)}>
													Edit
												</Button>
												<Button
													size="sm"
													variant="danger"
													onClick={async () => {
														const ok = await confirm({
															title: `Delete variant ${v.sku}?`,
															description:
																"Shoppers will no longer be able to pick this combination. Existing orders keep the line they already have.",
															confirmLabel: "Delete",
															destructive: true,
														});
														if (!ok) return;
														try {
															await api.delete(
																`admin/variants/item?id=${encodeURIComponent(v.id)}`,
															);
															toast.success("Variant deleted");
															if (productId) await loadVariants(productId);
														} catch (err) {
															toast.error(
																"Delete failed",
																err instanceof Error ? err.message : undefined,
															);
														}
													}}
												>
													Delete
												</Button>
											</div>
										),
									},
								]}
							/>
						)}
					</>
				)}
			</Card>

			{(creating || editing) && productId && (
				<VariantEditor
					key={editing?.id ?? "new"}
					productId={productId}
					initial={editing}
					onClose={() => {
						setEditing(null);
						setCreating(false);
					}}
					onSave={async (payload) => {
						try {
							if (editing) {
								await api.post(`admin/variants/item?id=${encodeURIComponent(editing.id)}`, payload);
								toast.success("Variant updated");
							} else {
								await api.post("admin/variants", payload);
								toast.success("Variant created");
							}
							setEditing(null);
							setCreating(false);
							await loadVariants(productId);
						} catch (err) {
							toast.error("Save failed", err instanceof Error ? err.message : undefined);
						}
					}}
				/>
			)}
		</div>
	);
}

function VariantEditor({
	productId,
	initial,
	onClose,
	onSave,
}: {
	productId: string;
	initial: ProductVariant | null;
	onClose: () => void;
	onSave: (payload: Record<string, unknown>) => Promise<void>;
}) {
	const [sku, setSku] = useState(initial?.sku ?? "");
	const [prices, setPrices] = useState<PriceMap>(initial?.prices ?? {});
	const [attrRows, setAttrRows] = useState<AttrRow[]>(() => attributesToRows(initial?.attributes));
	const [stockQuantity, setStockQuantity] = useState<number | null>(initial?.stockQuantity ?? null);
	const [trackStock, setTrackStock] = useState(initial?.stockQuantity !== null);
	const [weightGrams, setWeightGrams] = useState<number | null>(initial?.weightGrams ?? null);
	const [imageMediaId, setImageMediaId] = useState(initial?.imageMediaId ?? "");
	const [imageUrl, setImageUrl] = useState(initial?.imageUrl ?? "");
	const [isActive, setIsActive] = useState(initial?.isActive ?? true);
	const [saving, setSaving] = useState(false);

	const attributes = rowsToAttributes(attrRows);
	const valid = sku.trim().length >= 1 && Object.keys(attributes).length > 0;

	return (
		// Overlay click-to-dismiss matches CouponsPage. Escape also closes.
		// biome-ignore lint/a11y/useSemanticElements: same overlay as the other admin editors
		<div
			role="dialog"
			aria-modal="true"
			tabIndex={-1}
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
			onKeyDown={(e) => {
				if (e.key === "Escape") onClose();
			}}
		>
			<div
				onClick={(e) => e.stopPropagation()}
				onKeyDown={(e) => e.stopPropagation()}
				style={{
					background: T.surface,
					border: `1px solid ${T.border}`,
					borderRadius: 8,
					maxWidth: 640,
					width: "100%",
					padding: "20px 24px",
					maxHeight: "90vh",
					overflowY: "auto",
				}}
			>
				<h2 style={{ margin: "0 0 12px" }}>{initial ? `Edit ${initial.sku}` : "New variant"}</h2>
				<FormField
					label="SKU"
					description="Must be unique across all variants in this store."
					required
				>
					<Input
						value={sku}
						onChange={(e) => setSku(e.currentTarget.value)}
						placeholder="TEE-M-BLACK"
						disabled={saving}
					/>
				</FormField>
				<FormField
					label="Options"
					description="Each row is one option the shopper picks, for example Size and Colour."
					required
				>
					<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
						{attrRows.map((row, i) => (
							<div key={row.id} style={{ display: "flex", gap: 8 }}>
								<Input
									value={row.key}
									placeholder="Size"
									onChange={(e) => {
										const next = [...attrRows];
										next[i] = { ...row, key: e.currentTarget.value };
										setAttrRows(next);
									}}
									disabled={saving}
									style={{ flex: 1 }}
								/>
								<Input
									value={row.value}
									placeholder="M"
									onChange={(e) => {
										const next = [...attrRows];
										next[i] = { ...row, value: e.currentTarget.value };
										setAttrRows(next);
									}}
									disabled={saving}
									style={{ flex: 1 }}
								/>
								<Button
									size="sm"
									disabled={saving || attrRows.length <= 1}
									onClick={() => setAttrRows(attrRows.filter((_, j) => j !== i))}
								>
									Remove
								</Button>
							</div>
						))}
						<Button
							size="sm"
							disabled={saving}
							onClick={() => setAttrRows([...attrRows, newAttrRow()])}
						>
							Add option
						</Button>
					</div>
				</FormField>
				<PriceMapInput
					value={prices}
					onChange={setPrices}
					field={{
						label: "Prices",
						help: "Leave a currency blank to fall back to the product price in that currency.",
					}}
					readOnly={saving}
				/>
				<FormField label="Stock">
					<Toggle
						label="Track stock for this variant"
						checked={trackStock}
						onChange={(next) => {
							setTrackStock(next);
							if (!next) setStockQuantity(null);
							else if (stockQuantity === null) setStockQuantity(0);
						}}
						disabled={saving}
					/>
					{trackStock && (
						<div style={{ marginTop: 8 }}>
							<NumberInput
								value={stockQuantity}
								onChange={(n) => setStockQuantity(typeof n === "number" ? n : 0)}
								min={0}
								step={1}
								disabled={saving}
							/>
						</div>
					)}
				</FormField>
				<FormField
					label="Weight (grams)"
					description="Optional. Used for weight-based shipping. Falls back to the product weight when empty."
				>
					<NumberInput
						value={weightGrams}
						onChange={(n) => setWeightGrams(typeof n === "number" ? n : null)}
						min={0}
						step={1}
						disabled={saving}
					/>
				</FormField>
				<FormField
					label="Image media id"
					description="Optional emdash media id shown when this variant is selected."
				>
					<Input
						value={imageMediaId}
						onChange={(e) => setImageMediaId(e.currentTarget.value)}
						disabled={saving}
					/>
				</FormField>
				<FormField
					label="Image URL"
					description="Optional http(s) URL when the image is not in the media library (print-on-demand mockups)."
				>
					<Input
						value={imageUrl}
						onChange={(e) => setImageUrl(e.currentTarget.value)}
						placeholder="https://"
						disabled={saving}
					/>
				</FormField>
				<FormField label="Status">
					<Toggle
						label="Active (shoppers can buy this combination)"
						checked={isActive}
						onChange={setIsActive}
						disabled={saving}
					/>
				</FormField>
				<div
					style={{
						display: "flex",
						justifyContent: "flex-end",
						gap: 8,
						marginTop: 16,
					}}
				>
					<Button onClick={onClose} disabled={saving}>
						Cancel
					</Button>
					<Button
						variant="primary"
						disabled={!valid || saving}
						onClick={async () => {
							setSaving(true);
							try {
								await onSave({
									productId,
									sku: sku.trim(),
									prices,
									attributes,
									stockQuantity: trackStock ? (stockQuantity ?? 0) : null,
									weightGrams,
									imageMediaId: imageMediaId.trim(),
									imageUrl: imageUrl.trim(),
									isActive,
								});
							} finally {
								setSaving(false);
							}
						}}
					>
						{saving ? "Saving…" : "Save variant"}
					</Button>
				</div>
			</div>
		</div>
	);
}
