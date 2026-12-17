import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ACCOUNT_COOKIE as PLUGIN_COOKIE } from "../src/accounts/tokens";
import { ACCOUNT_COOKIE, accountCookieOptions, verifySignIn } from "../src/astro/account";
import AccountIsland from "../src/astro/islands/AccountIsland";

const source = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const future = new Date(Date.now() + 86_400_000).toISOString();

describe("storefront sign-in", () => {
	it("uses the plugin's cookie name", () => {
		expect(ACCOUNT_COOKIE).toBe(PLUGIN_COOKIE);
	});

	it("cookie is Secure on https and not on http", () => {
		const https = accountCookieOptions("https://shop.example", future);
		expect(https).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", secure: true });
		expect(https.expires.toISOString()).toBe(future);
		expect(accountCookieOptions("http://localhost:4321", future).secure).toBe(false);
	});

	it("verifySignIn posts the token with the store's Origin and returns the session", async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const original = globalThis.fetch;
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url: String(url), init });
			return Response.json({ sessionToken: "s".repeat(43), expiresAt: future });
		}) as typeof fetch;
		try {
			expect(await verifySignIn("https://shop.example", "tok")).toEqual({
				ok: true,
				sessionToken: "s".repeat(43),
				expiresAt: future,
			});
		} finally {
			globalThis.fetch = original;
		}
		expect(calls[0]?.url).toBe(
			"https://shop.example/_emdash/api/plugins/dashcommerce/account/verify",
		);
		expect(new Headers(calls[0]?.init?.headers).get("origin")).toBe("https://shop.example");
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ token: "tok" });
	});

	it("verifySignIn passes on the plugin's message when the link is used up", async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async () =>
			Response.json(
				{ error: "This sign-in link has expired or was already used." },
				{ status: 400 },
			)) as unknown as typeof fetch;
		try {
			expect(await verifySignIn("https://shop.example", "tok")).toEqual({
				ok: false,
				message: "This sign-in link has expired or was already used.",
			});
		} finally {
			globalThis.fetch = original;
		}
	});

	it("verify page GET does not call account/verify", () => {
		const page = source("../../starter/src/pages/account/verify.astro");
		expect(page).toMatch(/Astro\.request\.method === "POST"[\s\S]*verifySignIn/);
		expect(page.indexOf("verifySignIn(")).toBeGreaterThan(
			page.indexOf('Astro.request.method === "POST"'),
		);
	});

	it("AccountIsland shows the email form when signed out", () => {
		const html = renderToStaticMarkup(<AccountIsland me={null} />);
		expect(html).toContain('type="email"');
		expect(html).toContain("Email me a sign-in link");
		expect(html).not.toContain("Sign out");
	});

	it("AccountIsland shows the account sections when signed in", () => {
		const html = renderToStaticMarkup(
			<AccountIsland
				me={{
					email: "ada@example.com",
					firstName: "Ada",
					lastName: null,
					acceptsMarketing: false,
					addresses: [],
					defaultShippingAddressId: null,
				}}
			/>,
		);
		for (const text of [
			"ada@example.com",
			"Orders",
			"Downloads",
			"Subscriptions",
			"Addresses",
			"Billing &amp; cards",
			"Sign out",
		]) {
			expect(html).toContain(text);
		}
	});
});

describe("pages a packed core can resolve", () => {
	it("account pages import the AccountPanel component, not the island path", () => {
		for (const file of ["index.astro", "verify.astro"]) {
			const src = readFileSync(
				fileURLToPath(new URL(`../../starter/src/pages/account/${file}`, import.meta.url)),
				"utf8",
			);
			expect(src).toContain('from "@dashcommerce/core/astro/components/AccountPanel.astro"');
			expect(src).not.toContain("astro/islands/");
		}
	});
});
