/**
 * Storefront text is typed in the admin and shown to shoppers, so it is
 * text, never markup: it cannot close the checkout's JSON script tag, it
 * cannot put HTML in a receipt, and only an Admin may change it.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PluginContext, RouteContext } from "emdash";
import { scriptJson } from "../src/astro/storefront-text";
import { composeOrderReceipt } from "../src/emails/receipt";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { Order } from "../src/types";
import { ADMIN_USER, EDITOR_USER, makeRouteContext } from "./helpers/route-harness";

const source = (path: string) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("text inside an inline JSON script", () => {
	const hostile = { a: "</script><script>alert(1)</script>", b: "<!-- x" };

	it("has no < left to close the tag, and still parses to the same text", () => {
		const json = scriptJson(hostile);
		expect(json).not.toContain("<");
		expect(JSON.parse(json)).toEqual(hostile);
	});

	it("is how the starter product page prints its JSON-LD", () => {
		const astro = source("../../starter/src/pages/shop/[slug].astro");
		expect(astro).toContain("const jsonLd = scriptJson({");
		expect(astro).not.toContain("const jsonLd = JSON.stringify(");
	});

	it("is how the hosted checkout prints its text", () => {
		const astro = source("../src/astro/components/HostedCheckoutForm.astro");
		expect(astro).toContain("set:html={scriptJson(hcText)}");
		expect(astro).not.toContain("set:html={JSON.stringify(");
	});
});

describe("shipping options in the hosted checkout", () => {
	it("are built as text, so a method name cannot add HTML", () => {
		const astro = source("../src/astro/components/HostedCheckoutForm.astro");
		const render = astro.slice(
			astro.indexOf("function renderMethods"),
			astro.indexOf("methList.querySelectorAll"),
		);
		expect(render).toContain(
			'label.querySelector(".hc-method-name > span")!.textContent = opt.label;',
		);
		// The markup template takes no values at all.
		expect(render).not.toContain("${");
	});
});

describe("the receipt's thanks line", () => {
	const kes = (amount: number) => ({ amount, currency: "KES" });
	const order = {
		orderNumber: "DC-1001",
		billingAddress: { firstName: "Wanjiru", country: "KE" },
		subtotal: kes(150000),
		discountTotal: kes(0),
		shippingTotal: kes(0),
		taxTotal: kes(0),
		taxLines: [],
		total: kes(150000),
	} as unknown as Order;

	it("shows override markup as text and keeps the total bold", () => {
		const email = composeOrderReceipt({
			order,
			items: [],
			siteName: "My Shop",
			text: { "email.receipt.thanksHtml": '<img src=x onerror="alert(1)"> Paid {total}' },
		});
		expect(email.html).not.toContain("<img");
		expect(email.html).toContain("&lt;img src=x");
		// \s: the currency formatter puts a no-break space after the code.
		expect(email.html).toMatch(/Paid <strong>KES\s1,500\.00<\/strong>/);
	});
});

describe("saving storefront text", () => {
	async function save(user: typeof ADMIN_USER | undefined) {
		const { ctx, kvStore } = makeRouteContext({});
		const routeCtx = {
			request: new Request("http://test/admin/settings", { method: "POST" }),
			input: { storefrontText: { "header.cart": "Basket" } },
			...(user ? { user } : {}),
		} as unknown as RouteContext;
		const handler = adminApiRoutes["admin/settings"].handler as (
			r: RouteContext,
			c: PluginContext,
		) => Promise<Response>;
		const res = await handler(routeCtx, ctx);
		return {
			status: res.status,
			body: await res.json(),
			saved: kvStore.get("settings:storefrontText"),
		};
	}

	for (const [who, user] of [
		["an editor", EDITOR_USER],
		["a call with no user", undefined],
	] as const) {
		it(`refuses ${who} and saves nothing`, async () => {
			const res = await save(user);
			expect(res.status).toBe(403);
			expect(res.body).toEqual({
				error: { code: "ADMIN_ONLY", message: "Only an admin can change storefront text." },
			});
			expect(res.saved).toBeUndefined();
		});
	}

	it("lets an admin save it", async () => {
		const res = await save(ADMIN_USER);
		expect(res.status).toBe(200);
		expect(res.saved).toEqual({ "header.cart": "Basket" });
	});
});
