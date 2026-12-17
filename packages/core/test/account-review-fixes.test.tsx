/** Fixes from the whole-branch review of buyer accounts. */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
	accountCookieOptions,
	isOwnOriginPost,
	configuredOrigin,
	storeOrigin,
	verifySignIn,
} from "../src/astro/account";
import AccountIsland, { OrderItems } from "../src/astro/islands/AccountIsland";
import { accountRoutes } from "../src/routes/account";
import { linkStripeCustomer } from "../src/routes/webhook";
import { accountsHarness } from "./helpers/accounts-harness";
import { makeRouteContext } from "./helpers/route-harness";

const page = (rel: string) =>
	readFileSync(
		fileURLToPath(new URL(`../../starter/src/pages/account/${rel}`, import.meta.url)),
		"utf8",
	);
const future = new Date(Date.now() + 86_400_000).toISOString();

describe("forged sign-in and sign-out posts", () => {
	it("only a POST whose browser Origin is the store counts", () => {
		const post = (origin?: string) =>
			new Request("http://10.0.0.5:8080/account/verify", {
				method: "POST",
				headers: origin ? { origin } : {},
			});
		expect(isOwnOriginPost(post("https://shop.example"), "https://shop.example")).toBe(true);
		expect(isOwnOriginPost(post("https://evil.example"), "https://shop.example")).toBe(false);
		expect(isOwnOriginPost(post(), "https://shop.example")).toBe(false);
	});

	it("verify and sign-out check the Origin before acting", () => {
		for (const [file, action] of [
			["verify.astro", "verifySignIn("],
			["sign-out.astro", "signOutSession("],
		] as const) {
			const src = page(file);
			expect(src).toContain("isOwnOriginPost(");
			expect(src.indexOf("isOwnOriginPost(")).toBeLessThan(src.indexOf(action));
		}
	});
});

describe("behind a proxy", () => {
	it("the store origin is the configured one, not the request's", async () => {
		const locals = { emdash: { config: { siteUrl: "https://run.example" } } };
		expect(
			await storeOrigin(
				locals,
				new URL("http://localhost:4321"),
				new URL("http://10.0.0.5:8080/account"),
			),
		).toBe("https://run.example");
		expect(
			await storeOrigin({}, new URL("https://built.example"), new URL("http://10.0.0.5:8080/")),
		).toBe("https://built.example");
	});

	it("the cookie is Secure when the store is https, whatever the request URL says", () => {
		expect(accountCookieOptions("https://shop.example", future).secure).toBe(true);
		expect(accountCookieOptions("http://localhost:4321", future).secure).toBe(false);
	});

	it("pages take the origin from storeOrigin", () => {
		for (const file of ["verify.astro", "sign-out.astro", "index.astro"]) {
			expect(page(file)).toContain("storeOrigin(");
			expect(page(file)).not.toContain("Astro.site ?? Astro.url");
		}
	});

	it("a refusal other than a used-up link shows a plain message, not 'Bad origin'", async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async () =>
			Response.json({ error: "Bad origin" }, { status: 403 })) as unknown as typeof fetch;
		try {
			const r = await verifySignIn("https://shop.example", "tok");
			expect(r.ok).toBe(false);
			expect(r.ok ? "" : r.message).not.toContain("Bad origin");
		} finally {
			globalThis.fetch = original;
		}
	});

	it("with no client IP, every buyer in an hour still gets a link", async () => {
		const h = accountsHarness();
		for (let i = 0; i < 40; i++) {
			await h.call(accountRoutes["account/sign-in-link"], {
				input: { email: `b${i}@example.com` },
				ip: null,
			});
		}
		expect(h.sent).toHaveLength(40);
	});
});

describe("account page", () => {
	it("shows an order's items", () => {
		const html = renderToStaticMarkup(
			<OrderItems
				items={[{ name: "Mug", quantity: 2, total: { currency: "USD", amount: 2400 } }]}
			/>,
		);
		expect(html).toContain("Mug");
		expect(html).toContain("× 2");
	});

	it("each saved address can be edited", () => {
		const html = renderToStaticMarkup(
			<AccountIsland
				me={{
					email: "a@b.co",
					firstName: null,
					lastName: null,
					acceptsMarketing: false,
					defaultShippingAddressId: null,
					addresses: [
						{
							id: "a1",
							firstName: "A",
							lastName: "B",
							line1: "1 St",
							city: "C",
							region: "",
							postalCode: "",
							country: "GB",
						},
					],
				}}
			/>,
		);
		expect(html).toContain(">Edit<");
	});
});

describe("hosted checkout email case", () => {
	it("Stripe's Bob@Example.com links to the existing bob@example.com", async () => {
		const { ctx, getCol } = makeRouteContext({});
		getCol("customers").set("cust_bob", {
			email: "bob@example.com",
			ordersCount: 1,
			totalSpent: {},
			acceptsMarketing: false,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const linked = await linkStripeCustomer(ctx, "Bob@Example.com", "cus_1");
		expect(linked.id).toBe("cust_bob");
		expect(getCol("customers").size).toBe(1);
	});
});

describe("behind a proxy, on EmDash before 1.8", () => {
	// Older EmDash has no getConfiguredSiteOrigin; core reads the same sources itself.
	it("reads config.siteUrl, then EMDASH_SITE_URL or SITE_URL", () => {
		expect(
			configuredOrigin({ emdash: { config: { siteUrl: "https://run.example/shop" } } }, {}),
		).toBe("https://run.example");
		expect(configuredOrigin({}, { EMDASH_SITE_URL: "https://env.example/x" })).toBe(
			"https://env.example",
		);
		expect(configuredOrigin({}, { SITE_URL: "https://site.example" })).toBe("https://site.example");
		expect(configuredOrigin({}, {})).toBeUndefined();
		expect(configuredOrigin({ emdash: { config: { siteUrl: "ftp://nope" } } }, {})).toBeUndefined();
	});
});
