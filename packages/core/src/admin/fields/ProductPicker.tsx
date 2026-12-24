/**
 * ProductPicker — catalog-aware editor for grouped product child IDs.
 * The product content API returns EmDash content IDs, matching the IDs stored
 * in `child_product_ids` and consumed by the storefront.
 */

import { useEffect, useMemo, useState } from "react";
import { Alert, Button, FormField, Input, Loading, usePluginAPI } from "../kit";

interface ProductOption {
	id: string;
	title: string;
	type: string;
	sku: string;
}

export interface ProductPickerProps {
	value?: string[] | string | null;
	onChange?: (next: string[]) => void;
	field?: { label?: string; help?: string; required?: boolean };
	readOnly?: boolean;
}

interface ProductPage {
	items: ProductOption[];
	cursor: string | null;
	hasMore: boolean;
}

function parseIds(value: ProductPickerProps["value"]): string[] {
	let parsed: unknown = value;
	if (typeof value === "string") {
		try {
			parsed = JSON.parse(value);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(parsed)) return [];
	return [
		...new Set(parsed.map((id) => (typeof id === "string" ? id.trim() : "")).filter(Boolean)),
	];
}

export function ProductPicker({ value, onChange, field, readOnly }: ProductPickerProps) {
	const api = usePluginAPI();
	const [products, setProducts] = useState<ProductOption[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [nextCursor, setNextCursor] = useState<string | null>(null);
	const [hasMore, setHasMore] = useState(false);
	const [loading, setLoading] = useState(true);
	const [loadingMore, setLoadingMore] = useState(false);
	const selectedIds = useMemo(() => parseIds(value), [value]);

	useEffect(() => {
		let alive = true;
		const timer = setTimeout(
			() => {
				setLoading(true);
				setProducts([]);
				setNextCursor(null);
				setHasMore(false);
				setError(null);
				api
					.get<ProductPage>("admin/products", { q: query.trim(), limit: 50 })
					.then((result) => {
						if (!alive) return;
						setProducts(result.items ?? []);
						setNextCursor(result.cursor);
						setHasMore(result.hasMore);
					})
					.catch((err) => {
						if (alive) setError(err instanceof Error ? err.message : "Could not load products");
					})
					.finally(() => {
						if (alive) setLoading(false);
					});
			},
			query ? 200 : 0,
		);
		return () => {
			alive = false;
			clearTimeout(timer);
		};
	}, [api, query]);

	async function loadMore(): Promise<void> {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		setError(null);
		try {
			const result = await api.get<ProductPage>("admin/products", {
				q: query.trim(),
				limit: 50,
				cursor: nextCursor,
			});
			setProducts((current) => [...current, ...(result.items ?? [])]);
			setNextCursor(result.cursor);
			setHasMore(result.hasMore);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load more products");
		} finally {
			setLoadingMore(false);
		}
	}

	const selectedProducts = useMemo(
		() => selectedIds.map((id) => products?.find((product) => product.id === id)),
		[products, selectedIds],
	);

	function toggle(id: string): void {
		if (selectedIds.includes(id)) onChange?.(selectedIds.filter((selected) => selected !== id));
		else onChange?.([...selectedIds, id]);
	}

	return (
		<FormField
			label={field?.label ?? "Child products"}
			description={field?.help ?? "Choose products to include in this grouped product."}
			{...(field?.required ? { required: true } : {})}
		>
			{error && products.length === 0 ? (
				<Alert type="error" title="Could not load products">
					{error}
				</Alert>
			) : loading ? (
				<Loading label="Loading products…" />
			) : (
				<div>
					{selectedIds.length > 0 && (
						<div
							aria-label="Selected child products"
							style={{ display: "grid", gap: "0.4rem", marginBottom: "0.75rem" }}
						>
							{selectedIds.map((id, index) => {
								const product = selectedProducts[index];
								return (
									<div key={id} style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
										<span>
											{product ? `${product.title} · ${product.sku}` : `Unknown product (${id})`}
										</span>
										<Button
											type="button"
											variant="secondary"
											disabled={readOnly}
											onClick={() => toggle(id)}
										>
											Remove
										</Button>
									</div>
								);
							})}
						</div>
					)}
					<Input
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
						placeholder="Search products by name or SKU"
						aria-label="Search products by name or SKU"
						disabled={readOnly}
					/>
					<fieldset
						aria-label="Available products"
						style={{
							border: 0,
							padding: 0,
							margin: "0.5rem 0 0",
							display: "grid",
							gap: "0.35rem",
							maxHeight: "16rem",
							overflowY: "auto",
						}}
					>
						{products.map((product) => {
							const selected = selectedIds.includes(product.id);
							return (
								<Button
									key={product.id}
									type="button"
									variant="secondary"
									aria-pressed={selected}
									disabled={readOnly}
									onClick={() => toggle(product.id)}
								>
									{selected ? "✓ " : "+ "}
									{product.title} · {product.sku}
								</Button>
							);
						})}
						{products.length === 0 && <span>No eligible products found.</span>}
					</fieldset>
					{hasMore && (
						<Button
							type="button"
							variant="secondary"
							disabled={loadingMore}
							onClick={() => void loadMore()}
						>
							{loadingMore ? "Loading…" : "Load more products"}
						</Button>
					)}
					{error && (
						<Alert type="error" title="Could not load more products">
							{error}
						</Alert>
					)}
				</div>
			)}
		</FormField>
	);
}
