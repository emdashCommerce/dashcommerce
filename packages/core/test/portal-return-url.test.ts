import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { customerPortalRoutes } from "../src/routes/customer-portal";
import { ownSiteUrl } from "../src/util/site-url";
import { makeRouteContext } from "./helpers/route-harness";

const ctx = { site: { url: "https://shop.example/" } } as unknown as PluginContext;

describe("return links the store puts in its own emails", () => {
	it("keeps a link back to the store, absolute or relative", () => {
		expect(ownSiteUrl(ctx, "https://shop.example/account?tab=billing", "/account")).toBe(
			"https://shop.example/account?tab=billing",
		);
		expect(ownSiteUrl(ctx, "/subscriptions/abc", "/account")).toBe(
			"https://shop.example/subscriptions/abc",
		);
	});

	it("replaces a link to anywhere else with the fallback page", () => {
		for (const hostile of [
			"https://evil.example/account",
			"//evil.example/account",
			"https://shop.example.evil.example/",
			"https://shop.example@evil.example/",
			"http://shop.example/account",
			"blob:https://shop.example/account",
			"javascript:alert(1)",
			"\\\\evil.example\\account",
			42,
			undefined,
		]) {
			expect(ownSiteUrl(ctx, hostile, "/account")).toBe("https://shop.example/account");
		}
	});

	it("never sends Stripe a return link to another site", async () => {
		const sent: string[] = [];
		const { ctx: routeCtx, getCol } = makeRouteContext(
			{ "settings:stripeSecretKey": "sk_test_portal" },
			async (_url, init) => {
				sent.push(new URLSearchParams(String(init?.body)).get("return_url") ?? "");
				return Response.json({ id: "bps_1", url: "https://billing.stripe.com/p/session/x" });
			},
		);
		getCol("customers").set("cust_1", {
			email: "buyer@example.com",
			stripeCustomerId: "cus_1",
		});

		const response = (await customerPortalRoutes["customer/portal-link"].handler(
			{
				...routeCtx,
				request: new Request("https://shop.example/customer/portal-link", { method: "POST" }),
				input: { email: "buyer@example.com", returnUrl: "https://evil.example/login" },
			} as RouteContext,
			routeCtx,
		)) as Response;

		expect(response.status).toBe(200);
		expect(sent).toEqual(["https://shop.example/account"]);
	});
});
