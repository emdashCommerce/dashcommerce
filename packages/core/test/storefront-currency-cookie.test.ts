/**
 * Cart responses tell server-rendered pages the cart's currency through the
 * `dashcommerce_currency` cookie, so product pages can show the same
 * currency as the cart. The session cookie comes back with the first write.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	STOREFRONT_CURRENCY_COOKIE,
	shopperCurrency,
	storefrontCurrency,
} from "../src/astro/currency";
import { cartRoutes } from "../src/routes/cart";

function stubCtx(settings: Record<string, unknown> = {}) {
	const store = new Map<string, unknown>(Object.entries(settings));
	return {
		kv: {
			async get(k: string) {
				return store.get(k) ?? null;
			},
			async set(k: string, v: unknown) {
				store.set(k, v);
			},
			async delete(k: string) {
				return store.delete(k);
			},
			async list() {
				return [];
			},
		},
		storage: {},
		log: { debug() {}, info() {}, warn() {}, error() {} },
	} as unknown as import("emdash").PluginContext;
}

function routeCtx(pathname: string, method: string, cookie?: string, input: unknown = {}) {
	return {
		input,
		request: new Request(`http://test${pathname}`, {
			method,
			headers: cookie ? { cookie } : {},
		}),
	} as unknown as import("emdash").RouteContext;
}

describe("currency cookie on cart responses", () => {
	it("sets the session cookie and the cart's currency on a new shopper's first write", async () => {
		const ctx = stubCtx({
			"settings:defaultCurrency": "USD",
			"settings:enabledCurrencies": ["USD", "KES"],
		});
		const res = (await cartRoutes["cart/currency"].handler(
			routeCtx("/cart/currency", "POST", undefined, { currency: "KES" }),
			ctx,
		)) as Response;
		expect(res.status).toBe(200);
		const cookies = res.headers.getSetCookie();
		expect(cookies).toHaveLength(2);
		expect(cookies[0]).toStartWith("dashcommerce_sid=");
		expect(cookies[1]).toBe(
			`${STOREFRONT_CURRENCY_COOKIE}=KES; Path=/; SameSite=Lax; Max-Age=2592000`,
		);
	});

	// A page reads the cart as it loads. If that read started a session, its
	// reply could land after an add to cart and swap the shopper to an empty cart.
	it("starts no session when a new shopper only reads the cart", async () => {
		const ctx = stubCtx({ "settings:defaultCurrency": "KES" });
		const res = (await cartRoutes.cart.handler(routeCtx("/cart", "GET"), ctx)) as Response;
		expect(res.status).toBe(200);
		expect(res.headers.getSetCookie()).toEqual([
			`${STOREFRONT_CURRENCY_COOKIE}=KES; Path=/; SameSite=Lax; Max-Age=2592000`,
		]);
		const { cart } = (await res.json()) as { cart: { items: unknown[]; sessionId: string } };
		expect(cart.items).toEqual([]);
		expect(await ctx.kv.get(`cart:${cart.sessionId}`)).toBeNull();
	});

	it("follows a currency switch, and only sets the currency for a returning shopper", async () => {
		const ctx = stubCtx({
			"settings:defaultCurrency": "USD",
			"settings:enabledCurrencies": ["USD", "KES"],
		});
		const sid = "dashcommerce_sid=shopper1";
		await cartRoutes.cart.handler(routeCtx("/cart", "GET", sid), ctx);
		const res = (await cartRoutes["cart/currency"].handler(
			routeCtx("/cart/currency", "POST", sid, { currency: "kes" }),
			ctx,
		)) as Response;
		expect(res.status).toBe(200);
		expect(res.headers.getSetCookie()).toEqual([
			`${STOREFRONT_CURRENCY_COOKIE}=KES; Path=/; SameSite=Lax; Max-Age=2592000`,
		]);
		expect(((await res.json()) as { cart: { currency: string } }).cart.currency).toBe("KES");
	});
});

describe("storefrontCurrency", () => {
	const jar = (value?: string) => ({
		get: (name: string) =>
			name === STOREFRONT_CURRENCY_COOKIE && value !== undefined ? { value } : undefined,
	});

	it("reads the cart's currency for pages", () => {
		expect(storefrontCurrency(jar("KES"))).toBe("KES");
		expect(storefrontCurrency(jar("kes"))).toBe("KES");
	});

	it("returns nothing before the first cart response, or for a value that isn't a currency code", () => {
		expect(storefrontCurrency(jar())).toBeUndefined();
		expect(storefrontCurrency(jar("%E0%A4%A"))).toBeUndefined();
		expect(storefrontCurrency(jar("<script>"))).toBeUndefined();
		expect(storefrontCurrency(jar("KESX"))).toBeUndefined();
	});
});

describe("shopperCurrency", () => {
	const jar = (value?: string) => ({
		get: (name: string) =>
			name === STOREFRONT_CURRENCY_COOKIE && value !== undefined ? { value } : undefined,
	});
	const settings =
		(values: Record<string, unknown>) =>
		async (key: string): Promise<unknown> =>
			values[key];

	it("follows the cart's currency when the shopper has one", async () => {
		expect(await shopperCurrency(jar("EUR"), settings({ defaultCurrency: "KES" }))).toBe("EUR");
	});

	it("uses the shop's default currency before the shopper has a cart", async () => {
		expect(await shopperCurrency(jar(), settings({ defaultCurrency: "kes" }))).toBe("KES");
	});

	it("returns nothing when neither is known, so prices fall back to the product's first", async () => {
		expect(await shopperCurrency(jar(), settings({}))).toBeUndefined();
		expect(await shopperCurrency(jar(), settings({ defaultCurrency: "<b>" }))).toBeUndefined();
	});
});

describe("product listings show the shopper's currency", () => {
	const source = (path: string) =>
		readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

	it("every starter listing reads it, falling back to the visitor's starting currency", () => {
		for (const page of [
			"index.astro",
			"shop/index.astro",
			"shop/[slug].astro",
			"category/[slug].astro",
			"tag/[slug].astro",
		]) {
			const text = source(`../../starter/src/pages/${page}`);
			expect(text, page).toContain(
				"const currency = await shopperCurrency(Astro.cookies, Astro.request);",
			);
			expect(text, page).not.toContain("storefrontCurrency(");
		}
	});

	it("core's grids, blocks and product details fall back to it without a currency prop", () => {
		for (const component of [
			"ProductGrid.astro",
			"ProductGridBlock.astro",
			"ProductEmbedBlock.astro",
			"ProductDetails.astro",
		]) {
			expect(source(`../src/astro/components/${component}`), component).toContain(
				"Astro.props.currency ?? (await shopperCurrency(Astro.cookies, Astro.request))",
			);
		}
		expect(source("../src/astro/components/ProductCard.astro")).toContain(
			"currency ?? storefrontCurrency(Astro.cookies) ??",
		);
	});
});
