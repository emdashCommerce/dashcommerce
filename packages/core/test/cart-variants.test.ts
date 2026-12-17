import { describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { cartRoutes } from "../src/routes/cart";
import type { CartState } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

describe("POST /cart/items with a variant", () => {
	it("stores variantId, variant weight and image on the line", async () => {
		const { ctx, getCol } = makeRouteContext({
			"settings:defaultCurrency": "KES",
		});
		const content = ctx.content;
		if (!content) throw new Error("missing content");
		const getProduct = content.get.bind(content);
		content.get = async (...args) => {
			const product = await getProduct(...args);
			if (!product) return null;
			return {
				...product,
				data: {
					...product.data,
					type: "variable",
					weight_grams: 500,
				},
			};
		};
		getCol("product_variants").set("var_m", {
			id: "var_m",
			productId: "prod_ticket",
			sku: "TICKET-M",
			prices: { KES: { amount: 150000 } },
			stockQuantity: null,
			weightGrams: 180,
			attributes: { Size: "M" },
			imageMediaId: "media_tee_m",
			isActive: true,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});

		const res = await cartRoutes["cart/items"].handler(
			{
				...ctx,
				input: { productId: "prod_ticket", variantId: "var_m", quantity: 1 },
				request: new Request("https://shop.example/cart/items", {
					method: "POST",
					headers: { Cookie: "dashcommerce_sid=sess_var" },
				}),
			} as unknown as RouteContext,
			ctx,
		);
		expect(res.status).toBe(200);
		const { cart } = (await res.json()) as { cart: CartState };
		expect(cart.items[0]).toMatchObject({
			productId: "prod_ticket",
			variantId: "var_m",
			weightGrams: 180,
			imageMediaId: "media_tee_m",
			unitPrice: { currency: "KES", amount: 150000 },
		});
	});
});
