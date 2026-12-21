/**
 * Switching the cart's currency drops a shipping option chosen in the old
 * one. The option's price is in that currency, so keeping it made every
 * later add fail with a currency mismatch until the shopper switched back.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import sandbox from "../src/sandbox-entry";
import type { CartState } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

const SESSION = "sess_currency_switch";

function shop() {
	const harness = makeRouteContext({
		"settings:defaultCurrency": "KES",
		"settings:enabledCurrencies": ["KES", "USD"],
	});
	const now = new Date().toISOString();
	harness.getCol("shipping_zones").set("zone_ke", {
		name: "Kenya",
		locations: [{ country: "KE" }],
		order: 0,
		createdAt: now,
		updatedAt: now,
	});
	harness.getCol("shipping_methods").set("rider", {
		zoneId: "zone_ke",
		title: "Rider",
		order: 0,
		enabled: true,
		config: { type: "flat_rate", amount: { amount: 50_000, currency: "KES" } },
		createdAt: now,
		updatedAt: now,
	});
	return harness;
}

async function call(
	ctx: PluginContext,
	route: string,
	opts: { method?: string; query?: string; input?: unknown } = {},
) {
	const routeCtx = {
		...ctx,
		request: new Request(`http://test/${route}${opts.query ?? ""}`, {
			method: opts.method ?? "POST",
			headers: { "Content-Type": "application/json", Cookie: `dashcommerce_sid=${SESSION}` },
		}),
		input: opts.input,
	} as unknown as RouteContext;
	const res = (await sandbox.routes[route].handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as { cart?: CartState; error?: string } };
}

async function addUsdPrice(ctx: PluginContext) {
	const mug = (await ctx.content?.get("products", "prod_mug")) as {
		data: { prices: Record<string, { amount: number }> };
	};
	mug.data.prices.USD = { amount: 1200 };
}

describe("switching currency after choosing shipping", () => {
	it("drops the old option, so the shopper can add items in the new currency", async () => {
		const { ctx } = shop();
		await addUsdPrice(ctx);

		const added = await call(ctx, "cart/items", { input: { productId: "prod_mug", quantity: 1 } });
		expect(added.status).toBe(200);
		await call(ctx, "cart/shipping-location", { input: { country: "KE" } });
		const chosen = await call(ctx, "cart/shipping-method", { input: { methodId: "rider" } });
		expect(chosen.body.cart?.shippingMethod?.amount).toEqual({ amount: 50_000, currency: "KES" });

		// The shopper empties the cart one line at a time, then switches.
		const lineId = added.body.cart?.items[0]?.lineId;
		await call(ctx, "cart/item", { method: "DELETE", query: `?lineId=${lineId}` });
		const switched = await call(ctx, "cart/currency", { input: { currency: "USD" } });
		expect(switched.status).toBe(200);
		expect(switched.body.cart?.shippingMethod).toBeUndefined();

		const again = await call(ctx, "cart/items", { input: { productId: "prod_mug", quantity: 1 } });
		expect(again.status).toBe(200);
		expect(again.body.cart?.currency).toBe("USD");
		expect(again.body.cart?.total).toEqual({ amount: 1200, currency: "USD" });
	});
});
