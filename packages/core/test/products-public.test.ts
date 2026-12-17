import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { productsPublicRoutes, toPublicVariant } from "../src/routes/products-public";
import type { ProductVariant } from "../src/types";
import { memoryCollection } from "./helpers/memory-store";

const now = "2026-12-16T00:00:00.000Z";

function variant(overrides: Partial<ProductVariant> = {}): ProductVariant {
	return {
		id: "var_m_black",
		productId: "prod_tee",
		sku: "TEE-M-BLACK",
		prices: { USD: { amount: 2999, compareAtAmount: 3499 } },
		stockQuantity: 4,
		weightGrams: 180,
		attributes: { Size: "M", Colour: "Black" },
		isActive: true,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

function ctxWithVariants(rows: ProductVariant[]): PluginContext {
	const store = memoryCollection<ProductVariant>();
	for (const row of rows) void store.put(row.id, row);
	return {
		storage: { product_variants: store },
		content: {
			async get(collection: string, id: string) {
				if (collection !== "products") return null;
				if (id === "prod_tee") {
					return { id: "prod_tee", slug: "graphic-tee", status: "published", data: {} };
				}
				return null;
			},
			async list(collection: string) {
				if (collection !== "products") return { items: [] };
				return {
					items: [{ id: "prod_tee", slug: "graphic-tee", status: "published", data: {} }],
				};
			},
		},
		log: { error() {}, warn() {}, info() {}, debug() {} },
	} as unknown as PluginContext;
}

async function list(ctx: PluginContext, productId: string) {
	const req = new Request(
		`http://localhost/_emdash/api/plugins/dashcommerce/products/variants?productId=${encodeURIComponent(productId)}`,
	);
	return productsPublicRoutes["products/variants"].handler({ request: req } as RouteContext, ctx);
}

describe("GET /products/variants", () => {
	it("answers 404 for a product that is not published, or not there", async () => {
		const draft = variant({ id: "var_draft", productId: "prod_draft" });
		const ctx = ctxWithVariants([draft]);
		const content = ctx.content as unknown as { get: (c: string, id: string) => Promise<unknown> };
		const get = content.get.bind(content);
		content.get = async (c: string, id: string) =>
			id === "prod_draft" ? { id, slug: "draft", status: "draft", data: {} } : get(c, id);
		expect((await list(ctx, "prod_draft")).status).toBe(404);
		expect((await list(ctx, "prod_missing")).status).toBe(404);
	});

	it("requires productId", async () => {
		const res = await list(ctxWithVariants([]), "");
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "productId required" });
	});

	it("lists only active variants and omits timestamps", async () => {
		const active = variant();
		const inactive = variant({
			id: "var_hidden",
			sku: "TEE-HIDDEN",
			isActive: false,
		});
		const res = await list(ctxWithVariants([active, inactive]), "prod_tee");
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			productId: string;
			items: Array<Record<string, unknown>>;
		};
		expect(body.productId).toBe("prod_tee");
		expect(body.items).toHaveLength(1);
		expect(body.items[0]).toEqual({
			id: "var_m_black",
			sku: "TEE-M-BLACK",
			prices: { USD: { amount: 2999, compareAtAmount: 3499 } },
			stockQuantity: 4,
			weightGrams: 180,
			attributes: { Size: "M", Colour: "Black" },
			isActive: true,
		});
		expect(body.items[0]).not.toHaveProperty("createdAt");
		expect(body.items[0]).not.toHaveProperty("updatedAt");
	});

	it("resolves a product slug to the content id", async () => {
		const res = await list(ctxWithVariants([variant()]), "graphic-tee");
		expect(res.status).toBe(200);
		const body = (await res.json()) as { productId: string; items: unknown[] };
		expect(body.productId).toBe("prod_tee");
		expect(body.items).toHaveLength(1);
	});

	it("resolves emdash media to imageUrl when no remote URL is stored", async () => {
		const ctx = ctxWithVariants([variant({ imageMediaId: "media_1" })]) as PluginContext & {
			media?: { get: (id: string) => Promise<{ url: string }> };
		};
		ctx.media = {
			get: async (id: string) => ({ url: `https://cdn.example/${id}.jpg` }),
		};
		const publicShape = await toPublicVariant(ctx, variant({ imageMediaId: "media_1" }));
		expect(publicShape.imageMediaId).toBe("media_1");
		expect(publicShape.imageUrl).toBe("https://cdn.example/media_1.jpg");
	});
});
