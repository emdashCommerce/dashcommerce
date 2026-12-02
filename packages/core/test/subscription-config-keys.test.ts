/**
 * Subscription settings written in snake_case (the demo catalogue, hand-written
 * JSON) must reach checkout with the same meaning as camelCase. A dropped
 * `interval_count` or `trial_days` changed what the customer was billed.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { normalizeProductFields } from "../src/products/normalize";
import sandbox from "../src/sandbox-entry";
import type { CartState } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

describe("subscription_config keys", () => {
	it("reads interval_count and trial_days written in snake_case", () => {
		const fields = normalizeProductFields({
			title: "Monthly Box",
			type: "subscription",
			subscription_config: { interval: "month", interval_count: 1, trial_days: 7 },
		});
		expect(fields.subscriptionConfig).toEqual({
			interval: "month",
			intervalCount: 1,
			trialDays: 7,
		});
	});

	it("reads the same keys from a JSON string", () => {
		const fields = normalizeProductFields({
			title: "Quarterly Box",
			type: "subscription",
			subscription_config: '{"interval":"month","interval_count":3}',
		});
		expect(fields.subscriptionConfig).toEqual({ interval: "month", intervalCount: 3 });
	});

	it("keeps camelCase settings as they are", () => {
		const fields = normalizeProductFields({
			title: "Weekly Box",
			type: "subscription",
			subscription_config: { interval: "week", intervalCount: 2, stripePriceId: "price_1" },
		});
		expect(fields.subscriptionConfig).toEqual({
			interval: "week",
			intervalCount: 2,
			stripePriceId: "price_1",
		});
	});
});

type Routes = Record<string, { handler: (r: RouteContext, c: PluginContext) => unknown }>;
const routes = sandbox.routes as unknown as Routes;

describe("a snake_case subscription product in the cart", () => {
	it("keeps its interval count, so checkout bills every 3 months, not monthly", async () => {
		const { ctx } = makeRouteContext({
			"settings:storeCurrency": "USD",
			"settings:currencies": ["USD"],
		});
		(ctx as unknown as { content: unknown }).content = {
			async get(collection: string, id: string) {
				if (collection !== "products" || id !== "prod_quarterly") return null;
				return {
					id: "prod_quarterly",
					status: "published",
					data: {
						title: "Quarterly box",
						type: "subscription",
						prices: { USD: { amount: 3000 } },
						manage_stock: false,
						subscription_config: { interval: "month", interval_count: 3, trial_days: 14 },
					},
				};
			},
		};
		const input = { productId: "prod_quarterly", quantity: 1 };
		const request = new Request("http://test/cart/items", {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: "dashcommerce_sid=sess_q" },
			body: JSON.stringify(input),
		});
		const handler = routes["cart/items"]?.handler;
		if (!handler) throw new Error("No cart/items route");
		const res = (await handler(
			{ ...ctx, request, input } as unknown as RouteContext,
			ctx,
		)) as Response;
		expect(res.status).toBe(200);

		const cart = await ctx.kv.get<CartState>("cart:sess_q");
		expect(cart?.items[0]?.subscriptionConfig).toEqual({
			interval: "month",
			intervalCount: 3,
			trialDays: 14,
		});
	});
});
