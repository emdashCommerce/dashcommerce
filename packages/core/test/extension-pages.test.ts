import { describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { extensionApiRoutes } from "../src/routes/extension-api";
import { accountsHarness } from "./helpers/accounts-harness";

const SECRET = "test-extension-secret-32-characters";
type Page = { items: { id: string }[]; cursor?: string; hasMore: boolean };

/** Follows the pages of a list the way an extension does, to the end. */
async function follow(
	route: "extension/orders" | "extension/events",
	seed: (h: ReturnType<typeof accountsHarness>) => void,
	params: Record<string, string> = {},
) {
	const h = accountsHarness();
	const ctx = h.ctx as unknown as { kv: { set(key: string, value: unknown): Promise<void> } };
	await ctx.kv.set("settings:extensionSecret", SECRET);
	seed(h);
	const ids: string[] = [];
	let cursor: string | undefined;
	do {
		const query = new URLSearchParams({ ...params, ...(cursor ? { cursor } : {}) });
		const request = new Request(`https://shop.example/${route}?${query}`, {
			headers: { authorization: `Bearer ${SECRET}` },
		});
		const routeCtx = { ...h.ctx, request, input: undefined } as unknown as RouteContext;
		const res = (await extensionApiRoutes[route].handler(routeCtx, h.ctx)) as Response;
		expect(res.status).toBe(200);
		const page = (await res.json()) as Page;
		ids.push(...page.items.map(({ id }) => id));
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
	return ids;
}

/** Row `n` changed on minute `n`; they are stored in another order. */
const COUNT = 230;
const at = (n: number) => new Date(Date.UTC(2026, 3, 1, 0, n)).toISOString();
const shuffled = Array.from({ length: COUNT }, (_, i) => (i * 7) % COUNT);
const inOrder = Array.from({ length: COUNT }, (_, n) => `row_${n}`);

describe("extension lists, page by page", () => {
	for (const [route, collection, field] of [
		["extension/orders", "orders", "updatedAt"],
		["extension/events", "integration_events", "createdAt"],
	] as const) {
		const seed = (h: ReturnType<typeof accountsHarness>) => {
			for (const n of shuffled) h.getCol(collection).set(`row_${n}`, { [field]: at(n) });
		};

		it(`${route} returns every row once, the oldest first`, async () => {
			expect(await follow(route, seed)).toEqual(inOrder);
			expect(await follow(route, seed, { limit: "30" })).toEqual(inOrder);
		});

		it(`${route} returns only what changed since`, async () => {
			expect(await follow(route, seed, { since: at(150) })).toEqual(inOrder.slice(150));
		});
	}
});
