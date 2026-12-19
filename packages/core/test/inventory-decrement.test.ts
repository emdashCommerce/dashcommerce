import { describe, expect, it } from "bun:test";
import { type LiveStockItem, liveStockLines } from "../src/admin/panels/LiveStockPanel";
import {
	decrementForOrderItem,
	OversoldError,
} from "../src/inventory/decrement";
import { restoreForOrderItem } from "../src/inventory/restore";
import { availableOnHand, stockLevelId } from "../src/inventory/stock";
import { money } from "../src/money";
import type { OrderItem, ProductFields, StockLevel } from "../src/types";
import { memoryCollection } from "./helpers/memory-store";

/**
 * Convert our camelCase ProductFields fixture into the snake_case
 * shape emdash returns from content.get. Keeps the individual `it`
 * blocks concise.
 */
function toSnake(f: ProductFields): Record<string, unknown> {
	return {
		title: f.title,
		type: f.type,
		prices: f.prices,
		sku: f.sku,
		manage_stock: f.manageStock,
		stock_quantity: f.stockQuantity,
		stock_status: f.stockStatus,
		backorders: f.backorders,
		low_stock_threshold: f.lowStockThreshold,
		below_threshold_at: f.belowThresholdAt,
		weight_grams: f.weightGrams,
		tax_class: f.taxClass,
		shipping_class_slug: f.shippingClassSlug,
		featured: f.featured,
		is_downloadable: f.isDownloadable,
		is_virtual: f.isVirtual,
	};
}

/**
 * Minimal stub of PluginContext. `draftAware: true` mimics EmDash 1.6:
 * content.update stages a draft and content.get still returns the live
 * published row.
 */
function makeCtx(opts: {
	product?: ProductFields;
	variantStock?: number | null;
	draftAware?: boolean;
}) {
	const productStore = new Map<string, { id: string; data: Record<string, unknown> }>();
	if (opts.product) {
		productStore.set("p1", {
			id: "p1",
			data: toSnake(opts.product),
			updatedAt: "2026-01-01T00:00:00Z",
		});
	}
	const variantStore = memoryCollection<Record<string, unknown>>();
	if (opts.variantStock !== undefined) {
		void variantStore.put("v1", {
			id: "v1",
			productId: "p1",
			sku: "SKU-V1",
			prices: {},
			stockQuantity: opts.variantStock,
			weightGrams: null,
			attributes: {},
			isActive: true,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		});
	}
	const ledger = memoryCollection<Record<string, unknown>>();
	const stockLevels = memoryCollection<StockLevel>();
	const productUpdates: Array<[string, Record<string, unknown>]> = [];
	const drafts: Array<{ id: string; data: Record<string, unknown> }> = [];

	const ctx = {
		content: {
			async get(collection: string, id: string) {
				if (collection !== "products") return null;
				return productStore.get(id) ?? null;
			},
			async update(
				collection: string,
				id: string,
				patch: Record<string, unknown>,
			) {
				if (collection !== "products") return;
				productUpdates.push([id, patch]);
				if (opts.draftAware) {
					const live = productStore.get(id);
					drafts.push({
						id,
						data: { ...(live?.data ?? {}), ...patch },
					});
					return;
				}
				const row = productStore.get(id);
				if (row) {
					productStore.set(id, { ...row, data: { ...row.data, ...patch } });
				}
			},
		},
		storage: {
			product_variants: variantStore,
			inventory_ledger: ledger,
			stock_levels: stockLevels,
		},
		log: {
			debug() {},
			info() {},
			warn() {},
			error() {},
		},
	} as unknown as import("emdash").PluginContext;

	return {
		ctx,
		ledger,
		productUpdates,
		drafts,
		variantStore,
		productStore,
		stockLevels,
	};
}

function orderItem(overrides: Partial<OrderItem> = {}): OrderItem {
	return {
		id: "oi1",
		orderId: "o1",
		productId: "p1",
		sku: "SKU",
		name: "Widget",
		quantity: 1,
		unitPrice: money("USD", 1000),
		lineSubtotal: money("USD", 1000),
		discountAmount: money("USD", 0),
		taxAmount: money("USD", 0),
		total: money("USD", 1000),
		isDigital: false,
		...overrides,
	};
}

function baseProduct(overrides: Partial<ProductFields> = {}): ProductFields {
	return {
		title: "Widget",
		type: "simple",
		prices: { USD: { amount: 1000 } },
		sku: "SKU",
		manageStock: true,
		stockQuantity: 5,
		stockStatus: "instock",
		backorders: "no",
		lowStockThreshold: null,
		belowThresholdAt: null,
		weightGrams: null,
		taxClass: "standard",
		shippingClassSlug: null,
		featured: false,
		isDownloadable: false,
		isVirtual: false,
		...overrides,
	};
}

async function liveOnHand(
	ctx: import("emdash").PluginContext,
	productId: string,
	contentQty: number | null,
	variantId?: string,
): Promise<number | null> {
	const { readLiveOnHand } = await import("../src/inventory/stock");
	return readLiveOnHand(ctx, productId, { variantId, contentQuantity: contentQty });
}

describe("decrementForOrderItem — product path", () => {
	it("decrements stock when sufficient", async () => {
		const { ctx, productUpdates, stockLevels } = makeCtx({
			product: baseProduct({ stockQuantity: 5 }),
		});
		const result = await decrementForOrderItem(ctx, orderItem({ quantity: 2 }));
		expect(result.newStock).toBe(3);
		expect(productUpdates).toHaveLength(0);
		const row = await stockLevels.get(stockLevelId("p1"));
		expect(row?.onHand).toBe(3);
		expect(row?.baseline).toBe(5);
	});

	it("throws OversoldError when decrement would go negative", async () => {
		const { ctx } = makeCtx({ product: baseProduct({ stockQuantity: 1 }) });
		await expect(
			decrementForOrderItem(ctx, orderItem({ quantity: 3 })),
		).rejects.toBeInstanceOf(OversoldError);
	});

	it("leaves stock untouched when throwing (no partial write)", async () => {
		const { ctx, productUpdates, stockLevels } = makeCtx({
			product: baseProduct({ stockQuantity: 1 }),
		});
		await expect(
			decrementForOrderItem(ctx, orderItem({ quantity: 3 })),
		).rejects.toBeInstanceOf(OversoldError);
		expect(productUpdates).toHaveLength(0);
		expect(stockLevels.rows.size).toBe(0);
	});

	it("skips decrement when product is not tracking stock", async () => {
		const { ctx, productUpdates, stockLevels } = makeCtx({
			product: baseProduct({ manageStock: false, stockQuantity: null }),
		});
		const result = await decrementForOrderItem(ctx, orderItem());
		expect(result.newStock).toBeNull();
		expect(productUpdates).toHaveLength(0);
		expect(stockLevels.rows.size).toBe(0);
	});

	it("stamps belowThresholdAt the first time stock dips below threshold", async () => {
		const { ctx, stockLevels } = makeCtx({
			product: baseProduct({
				stockQuantity: 10,
				lowStockThreshold: 5,
				belowThresholdAt: null,
			}),
		});
		const result = await decrementForOrderItem(ctx, orderItem({ quantity: 6 }));
		expect(result.belowThreshold).toBe(true);
		const row = await stockLevels.get(stockLevelId("p1"));
		expect(row?.belowThresholdAt).toBeTruthy();
	});

	it("does NOT re-stamp belowThresholdAt on subsequent decrements", async () => {
		const { ctx, stockLevels } = makeCtx({
			product: baseProduct({
				stockQuantity: 3,
				lowStockThreshold: 5,
				belowThresholdAt: "2026-01-01T00:00:00Z",
			}),
		});
		const result = await decrementForOrderItem(ctx, orderItem({ quantity: 1 }));
		expect(result.belowThreshold).toBe(false);
		const row = await stockLevels.get(stockLevelId("p1"));
		expect(row?.belowThresholdAt).toBe("2026-01-01T00:00:00Z");
	});
});

describe("decrementForOrderItem — variant path", () => {
	it("decrements a variant with sufficient stock", async () => {
		const { ctx, variantStore, stockLevels } = makeCtx({ variantStock: 4 });
		const result = await decrementForOrderItem(
			ctx,
			orderItem({ variantId: "v1", quantity: 2 }),
		);
		expect(result.newStock).toBe(2);
		const v = (await variantStore.get("v1")) as { stockQuantity: number };
		expect(v.stockQuantity).toBe(4);
		const row = await stockLevels.get(stockLevelId("p1", "v1"));
		expect(row?.onHand).toBe(2);
		expect(row?.baseline).toBe(4);
	});

	it("throws OversoldError for variant going negative", async () => {
		const { ctx } = makeCtx({ variantStock: 1 });
		await expect(
			decrementForOrderItem(ctx, orderItem({ variantId: "v1", quantity: 2 })),
		).rejects.toBeInstanceOf(OversoldError);
	});

	it("skips when variant is not tracking stock", async () => {
		const { ctx, variantStore, stockLevels } = makeCtx({ variantStock: null });
		const result = await decrementForOrderItem(
			ctx,
			orderItem({ variantId: "v1" }),
		);
		expect(result.newStock).toBeNull();
		const v = (await variantStore.get("v1")) as { stockQuantity: unknown };
		expect(v.stockQuantity).toBeNull();
		expect(stockLevels.rows.size).toBe(0);
	});
});

describe("draft-staging content.update (EmDash 1.6)", () => {
	it("lowers live stock even when content.update only stages a draft", async () => {
		const { ctx, productStore, drafts, productUpdates, stockLevels } = makeCtx({
			product: baseProduct({ stockQuantity: 25 }),
			draftAware: true,
		});
		const first = await decrementForOrderItem(ctx, orderItem({ quantity: 1 }));
		expect(first.newStock).toBe(24);
		expect(productStore.get("p1")?.data.stock_quantity).toBe(25);
		expect(drafts).toHaveLength(0);
		expect(productUpdates).toHaveLength(0);
		expect(await liveOnHand(ctx, "p1", 25)).toBe(24);

		const second = await decrementForOrderItem(
			ctx,
			orderItem({ id: "oi2", orderId: "o2", quantity: 1 }),
		);
		expect(second.newStock).toBe(23);
		expect(productStore.get("p1")?.data.stock_quantity).toBe(25);
		expect(await liveOnHand(ctx, "p1", 25)).toBe(23);
		const row = await stockLevels.get(stockLevelId("p1"));
		expect(row?.onHand).toBe(23);
		expect(row?.baseline).toBe(25);
	});

	it("would have left live stock stuck if it wrote through content.update", async () => {
		const { ctx, productStore, drafts } = makeCtx({
			product: baseProduct({ stockQuantity: 25 }),
			draftAware: true,
		});
		await ctx.content!.update!("products", "p1", { stock_quantity: 24 });
		expect(productStore.get("p1")?.data.stock_quantity).toBe(25);
		expect(drafts).toHaveLength(1);
		expect(drafts[0]?.data.stock_quantity).toBe(24);
		expect(availableOnHand(25, null)).toBe(25);
	});

});

describe("merchant baseline reset and restore", () => {
	it("resets from a published stock_quantity change", async () => {
		const { ctx, productStore } = makeCtx({
			product: baseProduct({ stockQuantity: 25 }),
		});
		await decrementForOrderItem(ctx, orderItem({ quantity: 1 }));
		expect(await liveOnHand(ctx, "p1", 25)).toBe(24);
		const live = productStore.get("p1");
		if (live) {
			productStore.set("p1", {
				...live,
				data: { ...live.data, stock_quantity: 50 },
				updatedAt: "2026-01-02T00:00:00Z",
			});
		}
		const next = await decrementForOrderItem(
			ctx,
			orderItem({ id: "oi2", orderId: "o2", quantity: 1 }),
		);
		expect(next.newStock).toBe(49);
		expect(await liveOnHand(ctx, "p1", 50)).toBe(49);
	});

	it("restores only units the order actually debited", async () => {
		const { ctx } = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		await decrementForOrderItem(ctx, orderItem({ quantity: 2 }));
		expect(await liveOnHand(ctx, "p1", 5)).toBe(3);
		const restored = await restoreForOrderItem(ctx, {
			orderItem: orderItem({ quantity: 2 }),
			quantity: 2,
			reason: "refund",
			refundId: "r1",
		});
		expect(restored.newStock).toBe(5);
		const extra = await restoreForOrderItem(ctx, {
			orderItem: orderItem({ quantity: 2 }),
			quantity: 2,
			reason: "refund",
			refundId: "r2",
		});
		expect(extra.newStock).toBeNull();
		expect(await liveOnHand(ctx, "p1", 5)).toBe(5);
	});

	it("skips a second decrement for the same order line", async () => {
		const { ctx, ledger } = makeCtx({ product: baseProduct({ stockQuantity: 5 }) });
		await decrementForOrderItem(ctx, orderItem({ quantity: 1 }));
		await decrementForOrderItem(ctx, orderItem({ quantity: 1 }));
		expect(await liveOnHand(ctx, "p1", 5)).toBe(4);
		expect(ledger.rows.size).toBe(1);
	});
});

describe("concurrent decrements", () => {
	it("does not lose a unit when two sales race", async () => {
		const { ctx } = makeCtx({ product: baseProduct({ stockQuantity: 2 }) });
		const [a, b] = await Promise.all([
			decrementForOrderItem(ctx, orderItem({ id: "oi-a", orderId: "oa", quantity: 1 })),
			decrementForOrderItem(ctx, orderItem({ id: "oi-b", orderId: "ob", quantity: 1 })),
		]);
		const hands = [a.newStock, b.newStock].sort();
		expect(hands).toEqual([0, 1]);
		expect(await liveOnHand(ctx, "p1", 2)).toBe(0);
	});

	it("lets only one of two last-unit sales succeed", async () => {
		const { ctx } = makeCtx({ product: baseProduct({ stockQuantity: 1 }) });
		const results = await Promise.allSettled([
			decrementForOrderItem(ctx, orderItem({ id: "oi-a", orderId: "oa", quantity: 1 })),
			decrementForOrderItem(ctx, orderItem({ id: "oi-b", orderId: "ob", quantity: 1 })),
		]);
		const ok = results.filter((r) => r.status === "fulfilled");
		const rejected = results.filter((r) => r.status === "rejected");
		expect(ok).toHaveLength(1);
		expect(rejected).toHaveLength(1);
		expect(rejected[0]?.status === "rejected" && rejected[0].reason).toBeInstanceOf(
			OversoldError,
		);
		expect(await liveOnHand(ctx, "p1", 1)).toBe(0);
	});

	it("does not lose a variant unit when two sales race", async () => {
		const { ctx } = makeCtx({ variantStock: 2 });
		const [a, b] = await Promise.all([
			decrementForOrderItem(
				ctx,
				orderItem({ id: "oi-a", orderId: "oa", variantId: "v1", quantity: 1 }),
			),
			decrementForOrderItem(
				ctx,
				orderItem({ id: "oi-b", orderId: "ob", variantId: "v1", quantity: 1 }),
			),
		]);
		const hands = [a.newStock, b.newStock].sort();
		expect(hands).toEqual([0, 1]);
		expect(await liveOnHand(ctx, "p1", 2, "v1")).toBe(0);
	});
});

describe("baseline races and same-number republish", () => {
	it("refuses to let an older published quantity overwrite a newer one", async () => {
		const { ctx, stockLevels } = makeCtx({
			product: baseProduct({ stockQuantity: 20 }),
		});
		const { adjustLiveStock } = await import("../src/inventory/stock");
		await stockLevels.put("p:p1", {
			productId: "p1",
			onHand: 19,
			baseline: 20,
			baselineAt: "2026-02-01T00:00:00Z",
			rev: 2,
			updatedAt: "2026-02-01T00:00:00Z",
		});
		const result = await adjustLiveStock(ctx, {
			productId: "p1",
			baseline: 10,
			baselineAt: "2026-01-01T00:00:00Z",
			delta: -1,
		});
		expect(result.onHand).toBe(18);
		const row = await stockLevels.get("p:p1");
		expect(row?.baseline).toBe(20);
		expect(row?.onHand).toBe(18);
		expect(availableOnHand(20, row)).toBe(18);
	});

	it("persists a published quantity change so toggling back cannot revive old on-hand", async () => {
		const { ctx, productStore, stockLevels } = makeCtx({
			product: baseProduct({ stockQuantity: 24 }),
		});
		await decrementForOrderItem(ctx, orderItem({ quantity: 1 }));
		expect(await liveOnHand(ctx, "p1", 24)).toBe(23);

		const live = productStore.get("p1");
		if (live) {
			productStore.set("p1", {
				...live,
				data: { ...live.data, stock_quantity: 25 },
				updatedAt: "2026-01-02T00:00:00Z",
			});
		}
		expect(await liveOnHand(ctx, "p1", 25)).toBe(25);
		expect((await stockLevels.get("p:p1"))?.baseline).toBe(25);
		expect((await stockLevels.get("p:p1"))?.onHand).toBe(25);

		const after = productStore.get("p1");
		if (after) {
			productStore.set("p1", {
				...after,
				data: { ...after.data, stock_quantity: 24 },
				updatedAt: "2026-01-03T00:00:00Z",
			});
		}
		expect(await liveOnHand(ctx, "p1", 24)).toBe(24);
		expect((await stockLevels.get("p:p1"))?.onHand).toBe(24);
	});
});

describe("GET /stock", () => {
	it("returns live on-hand, not the published content field", async () => {
		const { ctx, productStore } = makeCtx({
			product: baseProduct({ stockQuantity: 25 }),
			draftAware: true,
		});
		await decrementForOrderItem(ctx, orderItem({ quantity: 1 }));
		expect(productStore.get("p1")?.data.stock_quantity).toBe(25);
		const { stockRoutes } = await import("../src/routes/stock");
		const request = new Request("http://test/stock?ids=p1");
		const res = (await stockRoutes.stock.handler(
			{ ...ctx, request } as unknown as import("emdash").RouteContext,
			ctx,
		)) as Response;
		const body = (await res.json()) as {
			items: Array<{ productId: string; onHand: number | null; tracked: boolean }>;
		};
		expect(body.items[0]?.productId).toBe("p1");
		expect(body.items[0]?.tracked).toBe(true);
		expect(body.items[0]?.onHand).toBe(24);
	});

	async function stockItem(ctx: import("emdash").PluginContext) {
		const { stockRoutes } = await import("../src/routes/stock");
		const request = new Request("http://test/stock?ids=p1");
		const res = (await stockRoutes.stock.handler(
			{ ...ctx, request } as unknown as import("emdash").RouteContext,
			ctx,
		)) as Response;
		const body = (await res.json()) as { items: LiveStockItem[] };
		return body.items[0] as LiveStockItem & { untrackedVariants?: number };
	}

	it("counts active variants that don't track stock, and still leaves them out of variants", async () => {
		// A card treats a product as sold out only when every active variant
		// is at 0, so it needs to know an untracked one exists.
		const { ctx } = makeCtx({
			product: baseProduct({ stockQuantity: 5 }),
			variantStock: null,
		});
		const item = await stockItem(ctx);
		expect(item.variants).toBeUndefined();
		expect(item.untrackedVariants).toBe(1);
		// The admin Live stock panel reads it as before.
		expect(liveStockLines(item)).toEqual(["5 in stock now"]);
	});

	it("keeps the admin panel's untracked message when product and variant don't track stock", async () => {
		const { ctx } = makeCtx({
			product: baseProduct({ manageStock: false, stockQuantity: null }),
			variantStock: null,
		});
		const item = await stockItem(ctx);
		expect(item.untrackedVariants).toBe(1);
		expect(liveStockLines(item)).toEqual(["Stock is not tracked for this product."]);
	});

	it("leaves untrackedVariants out when every active variant tracks stock", async () => {
		const { ctx } = makeCtx({ product: baseProduct(), variantStock: 2 });
		const item = await stockItem(ctx);
		expect(item.variants).toEqual([expect.objectContaining({ variantId: "v1", onHand: 2 })]);
		expect("untrackedVariants" in item).toBe(false);
	});
});

describe("admin set-stock", () => {
	it("restocks to the published baseline after sales (same-number restock)", async () => {
		const { ctx, stockLevels, ledger } = makeCtx({
			product: baseProduct({ stockQuantity: 10 }),
		});
		await decrementForOrderItem(ctx, orderItem({ quantity: 3 }));
		expect(await liveOnHand(ctx, "p1", 10)).toBe(7);

		const { adminApiRoutes } = await import("../src/routes/admin-api");
		const res = await adminApiRoutes["admin/stock/set"].handler(
			{
				request: new Request("http://test/admin/stock/set", { method: "POST" }),
				input: { productId: "p1", quantity: 10 },
			} as unknown as import("emdash").RouteContext,
			ctx,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			productId: string;
			onHand: number;
			previousOnHand: number;
			delta: number;
		};
		expect(body.onHand).toBe(10);
		expect(body.previousOnHand).toBe(7);
		expect(body.delta).toBe(3);
		expect(body.productId).toBe("p1");
		expect(await liveOnHand(ctx, "p1", 10)).toBe(10);
		const row = await stockLevels.get("p:p1");
		expect(row?.baseline).toBe(10);
		expect(row?.onHand).toBe(10);
		const entries = Array.from(ledger.rows.values()) as Array<{
			reason: string;
			delta: number;
			newStockLevel: number;
		}>;
		expect(
			entries.some(
				(e) => e.reason === "admin_adjustment" && e.delta === 3 && e.newStockLevel === 10,
			),
		).toBe(true);
	});

	it("sets variant live stock without changing the published variant quantity", async () => {
		const { ctx, variantStore } = makeCtx({ variantStock: 10 });
		await decrementForOrderItem(
			ctx,
			orderItem({ variantId: "v1", quantity: 3 }),
		);
		expect(await liveOnHand(ctx, "p1", 10, "v1")).toBe(7);

		const { adminApiRoutes } = await import("../src/routes/admin-api");
		const res = await adminApiRoutes["admin/stock/set"].handler(
			{
				request: new Request("http://test/admin/stock/set", { method: "POST" }),
				input: { productId: "p1", variantId: "v1", quantity: 10 },
			} as unknown as import("emdash").RouteContext,
			ctx,
		);
		expect(res.status).toBe(200);
		expect(await liveOnHand(ctx, "p1", 10, "v1")).toBe(10);
		const variant = await variantStore.get("v1");
		expect(variant?.stockQuantity).toBe(10);
	});
});
