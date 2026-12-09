import { expect, it } from "bun:test";
import { recoverAbandoned } from "../src/abandoned-cart/recover";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

it("claims one reminder per cart lifetime and preserves cart edits across uncertain delivery", async () => {
	const sessionId = "reused-cart-session";
	const key = `cart:${sessionId}`;
	const cart = {
		...ticketCart(sessionId),
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
	};
	const { ctx, kvStore } = makeRouteContext({ [key]: cart, "settings:abandonedCartDelayHours": 0 });
	ctx.kv.list = async (prefix = "") =>
		[...kvStore]
			.filter(([entry]) => entry.startsWith(prefix))
			.map(([entry, value]) => ({ key: entry, value }));
	let deliveries = 0;
	Object.assign(ctx, {
		plugin: { id: "dashcommerce" },
		email: {
			async send() {
				deliveries++;
				await ctx.kv.set(key, { ...cart, customerEmail: "edited@example.com" });
				throw new Error("Transport did not confirm delivery");
			},
		},
	});
	await Promise.all([recoverAbandoned(ctx), recoverAbandoned(ctx)]);
	await recoverAbandoned(ctx);
	expect(deliveries).toBe(1);
	expect(await ctx.kv.get(key)).toMatchObject({ customerEmail: "edited@example.com" });

	await ctx.kv.set(key, { ...cart, createdAt: "2026-01-02T00:00:00.000Z" });
	await recoverAbandoned(ctx);
	expect(deliveries).toBe(2);
});
