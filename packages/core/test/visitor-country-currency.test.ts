/**
 * A new visitor starts in their country's currency when the shop maps one
 * (`settings:currencyByCountry`), among the currencies it has enabled, and
 * in the default currency otherwise. An existing cart keeps its currency.
 */

import { describe, expect, it } from "bun:test";
import { shopperCurrency } from "../src/astro/currency";
import { startingCurrency, visitorCountry } from "../src/astro/starting-currency";
import { cartRoutes } from "../src/routes/cart";
import { validateSettings } from "../src/settings/schema";

function stubCtx(settings: Record<string, unknown> = {}) {
	const store = new Map<string, unknown>(Object.entries(settings));
	const reads: string[] = [];
	const ctx = {
		kv: {
			async get(k: string) {
				reads.push(k);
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
	return { ctx, reads };
}

function request(headers: Record<string, string> = {}, cf?: { country?: string }): Request {
	const req = new Request("http://test/cart", { headers });
	if (cf) Object.defineProperty(req, "cf", { value: cf });
	return req;
}

function routeCtx(req: Request, input: unknown = {}) {
	return { input, request: req } as unknown as import("emdash").RouteContext;
}

const KENYA_SHOP = {
	"settings:defaultCurrency": "USD",
	"settings:enabledCurrencies": ["USD", "KES"],
	"settings:currencyByCountry": { KE: "KES" },
};

async function newCartCurrency(settings: Record<string, unknown>, req: Request): Promise<string> {
	const { ctx } = stubCtx(settings);
	const res = (await cartRoutes.cart.handler(routeCtx(req), ctx)) as Response;
	expect(res.status).toBe(200);
	return ((await res.json()) as { cart: { currency: string } }).cart.currency;
}

describe("visitorCountry", () => {
	it("reads Cloudflare's request.cf.country ahead of the header", () => {
		expect(visitorCountry(request({ "cf-ipcountry": "US" }, { country: "ke" }))).toBe("KE");
	});

	it("falls back to the CF-IPCountry header", () => {
		expect(visitorCountry(request({ "CF-IPCountry": "KE" }))).toBe("KE");
	});

	it("treats unknown, Tor, malformed and missing as no country", () => {
		for (const value of ["XX", "T1", "KEN", "", "1A"]) {
			expect(visitorCountry(request({ "cf-ipcountry": value }))).toBeUndefined();
		}
		expect(visitorCountry(request())).toBeUndefined();
		expect(visitorCountry(undefined)).toBeUndefined();
	});
});

describe("startingCurrency", () => {
	const base = { map: { KE: "KES" }, enabled: ["USD", "KES"], fallback: "USD" };

	it("uses the mapped currency for a mapped country", () => {
		expect(startingCurrency({ ...base, country: "KE" })).toBe("KES");
	});

	it("uses the default for an unmapped country or none", () => {
		expect(startingCurrency({ ...base, country: "US" })).toBe("USD");
		expect(startingCurrency({ ...base, country: undefined })).toBe("USD");
	});

	it("uses the default when the mapped currency is no longer enabled", () => {
		expect(startingCurrency({ ...base, country: "KE", enabled: ["USD"] })).toBe("USD");
	});
});

describe("a new cart starts in the visitor's currency", () => {
	it("starts a Kenyan visitor's cart in KES and sets the currency cookie", async () => {
		const { ctx } = stubCtx(KENYA_SHOP);
		const res = (await cartRoutes.cart.handler(
			routeCtx(request({ "cf-ipcountry": "KE" })),
			ctx,
		)) as Response;
		expect(((await res.json()) as { cart: { currency: string } }).cart.currency).toBe("KES");
		expect(res.headers.getSetCookie()).toContain(
			"dashcommerce_currency=KES; Path=/; SameSite=Lax; Max-Age=2592000",
		);
	});

	it("starts other visitors in the default currency", async () => {
		expect(await newCartCurrency(KENYA_SHOP, request({ "cf-ipcountry": "US" }))).toBe("USD");
		expect(await newCartCurrency(KENYA_SHOP, request({ "cf-ipcountry": "XX" }))).toBe("USD");
		expect(await newCartCurrency(KENYA_SHOP, request())).toBe("USD");
	});

	it("ignores a mapped currency the shop no longer has enabled", async () => {
		const settings = { ...KENYA_SHOP, "settings:enabledCurrencies": ["USD"] };
		expect(await newCartCurrency(settings, request({ "cf-ipcountry": "KE" }))).toBe("USD");
	});

	it("behaves as before for a shop with no map", async () => {
		const settings = { "settings:defaultCurrency": "KES" };
		expect(await newCartCurrency(settings, request({ "cf-ipcountry": "US" }))).toBe("KES");
	});

	it("keeps an existing cart's currency whatever the country", async () => {
		const { ctx } = stubCtx(KENYA_SHOP);
		const sid = { cookie: "dashcommerce_sid=returning1" };
		await cartRoutes.cart.handler(routeCtx(request({ ...sid, "cf-ipcountry": "US" })), ctx);
		const res = (await cartRoutes.cart.handler(
			routeCtx(request({ ...sid, "cf-ipcountry": "KE" })),
			ctx,
		)) as Response;
		expect(((await res.json()) as { cart: { currency: string } }).cart.currency).toBe("USD");
	});

	it("reads no extra settings for a visitor who already has a cart", async () => {
		const { ctx, reads } = stubCtx(KENYA_SHOP);
		const sid = { cookie: "dashcommerce_sid=returning2" };
		await cartRoutes.cart.handler(routeCtx(request({ ...sid, "cf-ipcountry": "KE" })), ctx);
		reads.length = 0;
		await cartRoutes.cart.handler(routeCtx(request({ ...sid, "cf-ipcountry": "KE" })), ctx);
		expect(reads).not.toContain("settings:currencyByCountry");
	});
});

describe("shopperCurrency before a cart exists", () => {
	const noCookie = { get: () => undefined };
	const reader = (settings: Record<string, unknown>) => async (key: string) =>
		settings[`settings:${key}`];

	it("matches the currency the visitor's new cart will start in", async () => {
		const kenyan = request({ "cf-ipcountry": "KE" });
		expect(await shopperCurrency(noCookie, reader(KENYA_SHOP), kenyan)).toBe("KES");
		expect(await shopperCurrency(noCookie, reader(KENYA_SHOP), request())).toBe("USD");
	});

	it("prefers the cart's cookie", async () => {
		const cookies = { get: () => ({ value: "USD" }) };
		const kenyan = request({ "cf-ipcountry": "KE" });
		expect(await shopperCurrency(cookies, reader(KENYA_SHOP), kenyan)).toBe("USD");
	});

	it("keeps today's answer without a request", async () => {
		expect(await shopperCurrency(noCookie, reader(KENYA_SHOP))).toBe("USD");
	});

	it("stays undefined when the shop has no default currency", async () => {
		const kenyan = request({ "cf-ipcountry": "KE" });
		expect(await shopperCurrency(noCookie, reader({}), kenyan)).toBeUndefined();
	});
});

describe("saving currencyByCountry", () => {
	const enabled = { currentEnabledCurrencies: ["USD", "KES"] };

	it("saves a valid map, upper-casing codes", () => {
		const report = validateSettings({ currencyByCountry: { ke: "kes" } }, enabled);
		expect(report.ok).toBe(true);
		expect(report.values.currencyByCountry).toEqual({ KE: "KES" });
	});

	it("refuses a code that isn't a country", () => {
		const report = validateSettings({ currencyByCountry: { KEN: "KES" } }, enabled);
		expect(report.errors.currencyByCountry).toBe("Use a two-letter country code, such as KE.");
	});

	it("refuses a currency the shop hasn't enabled", () => {
		const report = validateSettings({ currencyByCountry: { NG: "NGN" } }, enabled);
		expect(report.errors.currencyByCountry).toBe(
			"Enable NGN under Enabled currencies before using it for a country.",
		);
	});

	it("checks against currencies enabled in the same save", () => {
		const report = validateSettings(
			{ enabledCurrencies: ["USD", "NGN"], currencyByCountry: { NG: "NGN" } },
			enabled,
		);
		expect(report.ok).toBe(true);
	});

	it("clears the map with null", () => {
		const report = validateSettings({ currencyByCountry: null }, enabled);
		expect(report.values.currencyByCountry).toEqual({});
	});
});
