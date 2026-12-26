import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { VariantValidationError, parseVariantWrite } from "../src/products/variants";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { ProductVariant } from "../src/types";
import { memoryCollection } from "./helpers/memory-store";

function jsonRequest(url: string, method: string, body?: unknown): RouteContext {
	return {
		request: new Request(url, {
			method,
			headers: body ? { "Content-Type": "application/json" } : undefined,
			body: body ? JSON.stringify(body) : undefined,
		}),
		input: body,
	} as unknown as RouteContext;
}

function makeCtx(opts?: { listThrows?: Error }) {
	const variants = memoryCollection<ProductVariant>();
	const products = [
		{
			id: "prod_tee",
			slug: "graphic-tee",
			status: "published",
			data: {
				title: "Logo Tee",
				type: "variable",
				sku: "TEE-001",
				prices: { USD: { amount: 2999 } },
				manage_stock: false,
				stock_quantity: null,
				stock_status: "instock",
				backorders: "no",
				low_stock_threshold: null,
				weight_grams: 180,
				tax_class: "standard",
				shipping_class_slug: null,
				featured: false,
				is_downloadable: false,
				is_virtual: false,
			},
		},
	];
	const ctx = {
		storage: { product_variants: variants },
		content: {
			async get(collection: string, id: string) {
				if (collection !== "products") return null;
				return products.find((p) => p.id === id) ?? null;
			},
			async list(collection: string) {
				if (opts?.listThrows) throw opts.listThrows;
				if (collection !== "products") return { items: [] };
				return { items: products };
			},
		},
		log: {
			error() {},
			warn() {},
			info() {},
			debug() {},
		},
	} as unknown as PluginContext;
	return { ctx, variants };
}

const payload = {
	productId: "prod_tee",
	sku: "TEE-M-BLACK",
	prices: { USD: { amount: 2999 } },
	attributes: { Size: "M", Colour: "Black" },
	stockQuantity: 4,
	weightGrams: 180,
	isActive: true,
};

describe("parseVariantWrite", () => {
	it("rejects a missing sku and a non-http image URL", () => {
		expect(() => parseVariantWrite({ productId: "p", sku: "" })).toThrow(VariantValidationError);
		expect(() =>
			parseVariantWrite({
				productId: "p",
				sku: "X",
				prices: {},
				imageUrl: "ftp://nope",
			}),
		).toThrow(/imageUrl/);
	});
});

describe("admin variant routes", () => {
	it("lists content products for the picker", async () => {
		const { ctx } = makeCtx();
		const res = await adminApiRoutes["admin/products"].handler(
			jsonRequest("http://localhost/admin/products", "GET"),
			ctx,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			items: Array<{ id: string; type: string; title: string }>;
		};
		expect(body.items).toEqual([
			expect.objectContaining({
				id: "prod_tee",
				slug: "graphic-tee",
				title: "Logo Tee",
				type: "variable",
				sku: "TEE-001",
			}),
		]);
	});

	it("searches beyond the first content page", async () => {
		const firstPage = Array.from({ length: 100 }, (_, index) => ({
			id: `prod_${index}`,
			data: { title: `Product ${index}`, type: "simple", sku: `SKU-${index}` },
		}));
		const matchingProduct = {
			id: "prod_later",
			data: { title: "Needle item", type: "simple", sku: "SKU-NEEDLE" },
		};
		let visitedSecondPage = false;
		const ctx = {
			content: {
				async list(_collection: string, options?: { cursor?: string }) {
					if (options?.cursor === "page-2") {
						visitedSecondPage = true;
						return { items: [matchingProduct], cursor: null, hasMore: false };
					}
					return { items: firstPage, cursor: "page-2", hasMore: true };
				},
			},
			log: { error() {}, warn() {}, info() {}, debug() {} },
		} as unknown as PluginContext;
		const res = await adminApiRoutes["admin/products"].handler(
			jsonRequest("http://localhost/admin/products?q=needle", "GET"),
			ctx,
		);
		expect(res.status).toBe(200);
		expect(visitedSecondPage).toBe(true);
		expect(await res.json()).toEqual({
			items: [
				expect.objectContaining({ id: "prod_later", title: "Needle item", sku: "SKU-NEEDLE" }),
			],
			cursor: null,
			hasMore: false,
		});
	});

	it("creates, lists, updates and deletes a variant", async () => {
		const { ctx, variants } = makeCtx();
		const created = await adminApiRoutes["admin/variants"].handler(
			jsonRequest("http://localhost/admin/variants", "POST", payload),
			ctx,
		);
		expect(created.status).toBe(201);
		const { variant } = (await created.json()) as { variant: ProductVariant };
		expect(variant.sku).toBe("TEE-M-BLACK");
		expect(variant.productId).toBe("prod_tee");
		expect(variant.attributes).toEqual({ Size: "M", Colour: "Black" });
		expect(variants.rows.size).toBe(1);

		const listed = await adminApiRoutes["admin/variants"].handler(
			jsonRequest("http://localhost/admin/variants?productId=prod_tee", "GET"),
			ctx,
		);
		expect(listed.status).toBe(200);
		const listBody = (await listed.json()) as { items: ProductVariant[] };
		expect(listBody.items).toHaveLength(1);
		expect(listBody.items[0]?.id).toBe(variant.id);

		const updated = await adminApiRoutes["admin/variants/item"].handler(
			jsonRequest(`http://localhost/admin/variants/item?id=${variant.id}`, "POST", {
				...payload,
				sku: "TEE-M-BLACK",
				stockQuantity: 0,
				isActive: false,
			}),
			ctx,
		);
		expect(updated.status).toBe(200);
		const after = (await updated.json()) as { variant: ProductVariant };
		expect(after.variant.stockQuantity).toBe(0);
		expect(after.variant.isActive).toBe(false);

		const deleted = await adminApiRoutes["admin/variants/item"].handler(
			jsonRequest(`http://localhost/admin/variants/item?id=${variant.id}`, "DELETE"),
			ctx,
		);
		expect(deleted.status).toBe(200);
		expect(variants.rows.size).toBe(0);
	});

	it("rejects a duplicate sku with 400", async () => {
		const { ctx } = makeCtx();
		const first = await adminApiRoutes["admin/variants"].handler(
			jsonRequest("http://localhost/admin/variants", "POST", payload),
			ctx,
		);
		expect(first.status).toBe(201);
		const dup = await adminApiRoutes["admin/variants"].handler(
			jsonRequest("http://localhost/admin/variants", "POST", {
				...payload,
				attributes: { Size: "L", Colour: "Black" },
			}),
			ctx,
		);
		expect(dup.status).toBe(400);
		expect(await dup.json()).toEqual({ error: "sku already in use" });
	});

	it("returns 404 when updating a missing variant", async () => {
		const { ctx } = makeCtx();
		const res = await adminApiRoutes["admin/variants/item"].handler(
			jsonRequest("http://localhost/admin/variants/item?id=missing", "POST", payload),
			ctx,
		);
		expect(res.status).toBe(404);
	});
});
