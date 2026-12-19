/**
 * Region names for more countries, and zone regions read the way the cart
 * stores the address's region, so a zone saved as "Lagos" or "NG-LA" still
 * matches once Nigeria has names.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PluginContext, RouteContext } from "emdash";
import { REGION_TABLE, regionCode, regionLabel, regionName } from "../src/data/regions";
import sandbox from "../src/sandbox-entry";
import { checkedRegion, pickZone, zoneAreas, zoneRegions } from "../src/shipping/calculate";
import type { Address, CartState, ShippingMethod, ShippingZone } from "../src/types";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

const iso = JSON.parse(
	readFileSync(fileURLToPath(new URL("./fixtures/iso-3166-2-codes.json", import.meta.url)), "utf8"),
) as { codes: Record<string, string[]> };

describe("the region table", () => {
	it("has exactly the ISO 3166-2 codes for every country it lists", () => {
		expect(Object.keys(REGION_TABLE).sort()).toEqual(Object.keys(iso.codes).sort());
		for (const [country, { regions }] of Object.entries(REGION_TABLE)) {
			const codes = regions.map((r) => r.code).sort();
			expect({ country, codes }).toEqual({ country, codes: [...iso.codes[country]].sort() });
		}
	});

	it("names each region once per country", () => {
		for (const { regions } of Object.values(REGION_TABLE)) {
			const names = regions.map((r) => r.name);
			expect(new Set(names).size).toBe(names.length);
		}
	});

	it("labels and names the new countries", () => {
		expect(regionLabel("NG")).toBe("State");
		expect(regionLabel("GH")).toBe("Region");
		expect(regionLabel("EG")).toBe("Region");
		expect(regionName("NG", "LA")).toBe("Lagos");
		expect(regionName("GH", "AA")).toBe("Greater Accra");
		expect(regionName("AE", "DU")).toBe("Dubai");
		expect(regionName("EG", "C")).toBe("C");
	});
});

describe("regionCode", () => {
	it("takes a code, a full code or a name", () => {
		for (const value of ["LA", "la", " NG-LA ", "Lagos", "lagos"]) {
			expect(regionCode("NG", value)).toBe("LA");
		}
		expect(regionCode("GH", "Greater Accra")).toBe("AA");
		expect(regionCode("ZA", "kwazulu natal")).toBe("KZN");
	});

	it("folds accents, so Sao Paulo finds São Paulo", () => {
		expect(regionCode("BR", "Sao Paulo")).toBe("SP");
		expect(regionCode("BR", "São Paulo")).toBe("SP");
	});

	it("maps India's replaced codes to the current ones", () => {
		expect(regionCode("IN", "UT")).toBe("UK");
		expect(regionCode("IN", "IN-TG")).toBe("TS");
		expect(regionCode("IN", "DN")).toBe("DH");
	});

	it("leaves unknown values and countries without names as given", () => {
		expect(regionCode("NG", "Atlantis")).toBe("Atlantis");
		expect(regionCode("EG", " Cairo ")).toBe("Cairo");
	});
});

function zone(id: string, locations: ShippingZone["locations"], order = 0): ShippingZone {
	return {
		id,
		name: id,
		locations,
		order,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

const lagosAddress = (region: string): Address => ({
	firstName: "",
	lastName: "",
	line1: "",
	city: "",
	postalCode: "",
	country: "NG",
	region,
});

describe("zones saved before Nigeria had names", () => {
	const zones = [
		zone("ng", [{ country: "NG" }]),
		zone("lagos", [{ country: "NG", regions: ["Lagos"] }]),
		zone("abuja", [{ country: "NG", regions: ["ng-fc"] }]),
	];

	it("match the address's code", () => {
		expect(pickZone(lagosAddress("LA"), zones)?.id).toBe("lagos");
		expect(pickZone(lagosAddress("FC"), zones)?.id).toBe("abuja");
		expect(pickZone(lagosAddress("KN"), zones)?.id).toBe("ng");
	});

	it("are listed once, as codes", () => {
		const both = [...zones, zone("lagos2", [{ country: "NG", regions: ["NG-LA"] }])];
		expect(zoneRegions(both).NG.sort()).toEqual(["FC", "LA"]);
		expect(checkedRegion("NG", "Lagos", both)).toBe("LA");
	});

	it("list their areas under the region's code", () => {
		const withAreas = [zone("lekki", [{ country: "NG", regions: ["Lagos"], areas: ["Lekki"] }])];
		expect(zoneAreas(withAreas).NG.regions).toEqual({ LA: ["Lekki"] });
	});
});

type Routes = Record<string, { handler: (r: RouteContext, c: PluginContext) => unknown }>;
const routes = sandbox.routes as unknown as Routes;

function shop(zones: ShippingZone[] = [], methods: ShippingMethod[] = []) {
	const { ctx, getCol } = makeRouteContext({});
	for (const z of zones) getCol("shipping_zones").set(z.id, z);
	for (const m of methods) getCol("shipping_methods").set(m.id, m);
	const call = async (path: string, sessionId: string, input?: unknown, method?: string) => {
		const request = new Request(`http://test/${path}`, {
			method: method ?? (input === undefined ? "GET" : "POST"),
			headers: { Cookie: `dashcommerce_sid=${sessionId}` },
		});
		const routeCtx = { ...(ctx as object), request, input } as unknown as RouteContext;
		const res = (await routes[path.split("?")[0]].handler(routeCtx, ctx)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	};
	return { ctx, call };
}

const kes = (amount: number) => ({ amount, currency: "KES" });

function flatRate(id: string, zoneId: string, amount: number): ShippingMethod {
	return {
		id,
		zoneId,
		type: "flat_rate",
		title: id,
		enabled: true,
		config: { type: "flat_rate", amount: kes(amount) },
		order: 0,
	};
}

describe("through the cart routes", () => {
	const zones = [
		zone("ng", [{ country: "NG" }]),
		zone("lagos", [{ country: "NG", regions: ["Lagos"] }]),
	];
	const methods = [flatRate("ship_ng", "ng", 3000), flatRate("ship_lagos", "lagos", 1000)];

	it("gives a Lagos shopper the old Lagos zone's rate", async () => {
		const { ctx, call } = shop(zones, methods);
		const sessionId = `sess_${Math.random()}`;
		await ctx.kv.set(`cart:${sessionId}`, { ...ticketCart(sessionId), shippingAddress: undefined });
		const loc = await call("cart/shipping-location", sessionId, { country: "NG", region: "LA" });
		expect((loc.body.cart as CartState).shippingAddress?.region).toBe("LA");
		const rates = await call("cart/shipping-methods", sessionId);
		expect((rates.body.options as Array<{ methodId: string }>).map((o) => o.methodId)).toEqual([
			"ship_lagos",
		]);
	});

	it("lists an old Lagos zone once among the delivery destinations", async () => {
		const both = [...zones, zone("lagos2", [{ country: "NG", regions: ["NG-LA"] }])];
		const { ctx, call } = shop(both, methods);
		const content = ctx.content;
		if (!content) throw new Error("the route harness has no content");
		const getProduct = content.get.bind(content);
		content.get = async (...args) => {
			const product = await getProduct(...args);
			return product && { ...product, data: { ...product.data, is_virtual: false } };
		};
		const sessionId = `sess_${Math.random()}`;
		const cart = ticketCart(sessionId);
		await ctx.kv.set(`cart:${sessionId}`, {
			...cart,
			items: cart.items.map((item) => ({ ...item, isDigital: false })),
		});
		const res = await call("cart/delivery", sessionId);
		expect(res.body.destinations).toEqual([
			{ country: "NG", anyRegion: true, regions: ["LA"], excludedRegions: [] },
		]);
	});

	it("offers the zone's region by name at hosted checkout", async () => {
		const { call } = shop(zones, methods);
		const res = await call("cart/shipping-regions", "any");
		expect((res.body.countries as Record<string, unknown>).NG).toEqual({
			label: "State",
			regions: [{ code: "LA", name: "Lagos" }],
		});
	});
});

describe("regions in the admin zone routes", () => {
	it("stores codes, whatever form the region came in", async () => {
		const { call } = shop();
		const res = await call("admin/shipping/zones", "admin", {
			name: "Lagos and Abuja",
			locations: [
				{ country: "NG", regions: ["Lagos", "NG-LA", "la", "Federal Capital Territory"] },
			],
		});
		expect(res.status).toBe(201);
		expect((res.body.zone as ShippingZone).locations).toEqual([
			{ country: "NG", regions: ["LA", "FC"] },
		]);
	});

	it("keeps Kenyan codes, and only drops the prefix where there are no names", async () => {
		const { call } = shop();
		const res = await call("admin/shipping/zones", "admin", {
			name: "Mixed",
			locations: [
				{ country: "KE", regions: ["30"] },
				{ country: "EG", regions: ["C", " ALX ", "EG-GZ"] },
			],
		});
		// Only the country prefix is dropped where there are no names.
		expect((res.body.zone as ShippingZone).locations).toEqual([
			{ country: "KE", regions: ["30"] },
			{ country: "EG", regions: ["C", "ALX", "GZ"] },
		]);
	});
});
