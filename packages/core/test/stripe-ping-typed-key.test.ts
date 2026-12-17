/** "Test Stripe connection" checks the key typed on the Settings page before it is saved. */

import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { adminApiRoutes } from "../src/routes/admin-api";
import { ADMIN_USER, makeRouteContext } from "./helpers/route-harness";

function stripeAccount(seen: string[]) {
	return async (url: string, init?: RequestInit) => {
		const auth = new Headers(init?.headers).get("Authorization") ?? "";
		seen.push(`${url} ${auth}`);
		return new Response(
			JSON.stringify({ id: "acct_typed", charges_enabled: true, payouts_enabled: false }),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	};
}

async function ping(ctx: PluginContext, input?: Record<string, unknown>) {
	const routeCtx = {
		request: new Request("http://test/admin/stripe/ping", { method: "POST" }),
		input,
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const res = (await adminApiRoutes["admin/stripe/ping"].handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("admin/stripe/ping", () => {
	it("checks a typed key when none is saved, and stores nothing", async () => {
		const seen: string[] = [];
		const { ctx, kvStore } = makeRouteContext({}, stripeAccount(seen));
		const res = await ping(ctx, { secretKey: "sk_test_typed123" });
		expect(res).toEqual({
			status: 200,
			body: { ok: true, accountId: "acct_typed", chargesEnabled: true, payoutsEnabled: false },
		});
		expect(seen).toEqual(["https://api.stripe.com/v1/account Bearer sk_test_typed123"]);
		expect(kvStore.has("settings:stripeSecretKey")).toBe(false);
	});

	it("prefers the typed key over the saved one, and uses the saved one when nothing is typed", async () => {
		const seen: string[] = [];
		const { ctx } = makeRouteContext(
			{ "settings:stripeSecretKey": "sk_test_saved" },
			stripeAccount(seen),
		);
		await ping(ctx, { secretKey: "sk_test_typed123" });
		await ping(ctx, {});
		expect(seen.map((s) => s.split(" ").pop())).toEqual(["sk_test_typed123", "sk_test_saved"]);
	});

	it("refuses something that is not a Stripe secret key, without calling Stripe", async () => {
		const seen: string[] = [];
		const { ctx } = makeRouteContext(
			{ "settings:stripeSecretKey": "sk_test_saved" },
			stripeAccount(seen),
		);
		const res = await ping(ctx, { secretKey: "pk_test_publishable" });
		expect(res.status).toBe(400);
		expect(res.body.ok).toBe(false);
		expect(seen).toEqual([]);
	});
});
