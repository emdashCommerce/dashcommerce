/**
 * "Check an address" on the Shipping page: `admin/shipping/check` reports the
 * zone checkout would pick for an address, why, and the options a shopper
 * there would see in each currency, without writing anything.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import sandbox from "../src/sandbox-entry";
import { methodsForAddress, zoneMatchReason } from "../src/shipping/calculate";
import type { Address, ShippingMethod, ShippingZone } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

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

function flatRate(id: string, zoneId: string, amount: number): ShippingMethod {
	return {
		id,
		zoneId,
		type: "flat_rate",
		title: id,
		enabled: true,
		config: { type: "flat_rate", amount: { amount, currency: "KES" } },
		order: 0,
	};
}

function pickup(id: string, zoneId: string): ShippingMethod {
	return {
		id,
		zoneId,
		type: "local_pickup",
		title: id,
		enabled: true,
		config: { type: "local_pickup", pickup: { location: "Moi Avenue" } },
		order: 1,
	};
}

const zones = [
	zone("Kenya", [{ country: "KE" }]),
	zone("Nairobi", [{ country: "KE", regions: ["30"] }]),
	zone("CBD", [{ country: "KE", postcodes: ["00100"] }]),
	zone("Westlands", [{ country: "KE", regions: ["30"], areas: ["Westlands"] }]),
	zone("Lagos", [{ country: "NG", regions: ["LA"] }]),
];

const methods = [
	flatRate("kenya_delivery", "Kenya", 50000),
	pickup("shop_pickup", "Kenya"),
	flatRate("nairobi_delivery", "Nairobi", 30000),
	flatRate("cbd_delivery", "CBD", 20000),
	flatRate("westlands_delivery", "Westlands", 15000),
	flatRate("lagos_delivery", "Lagos", 90000),
	{ ...flatRate("nairobi_off", "Nairobi", 10000), enabled: false },
	{
		id: "cbd_courier",
		zoneId: "CBD",
		type: "weight_based",
		title: "cbd_courier",
		enabled: true,
		config: {
			type: "weight_based",
			currency: "KES",
			base: { amount: 25000, currency: "KES" },
			perGram: 5,
		},
		order: 0,
	},
];

type Routes = Record<string, { handler: (r: RouteContext, c: PluginContext) => unknown }>;
const routes = sandbox.routes as unknown as Routes;

function shop(kv: Record<string, unknown> = { "settings:defaultCurrency": "KES" }) {
	const harness = makeRouteContext(kv);
	for (const z of zones) harness.getCol("shipping_zones").set(z.id, z);
	for (const m of methods) harness.getCol("shipping_methods").set(m.id, m);
	const check = async (input: unknown, method = "POST") => {
		const request = new Request("http://test/admin/shipping/check", { method });
		const routeCtx = { ...(harness.ctx as object), request, input } as unknown as RouteContext;
		const res = (await routes["admin/shipping/check"].handler(routeCtx, harness.ctx)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	};
	return { ...harness, check };
}

type Currencies = Array<{ currency: string; options: Array<{ methodId: string }> }>;

function optionIds(body: Record<string, unknown>, currency = "KES"): string[] {
	const entry = (body.currencies as Currencies).find((c) => c.currency === currency);
	return entry?.options.map((o) => o.methodId) ?? [];
}

describe("zoneMatchReason", () => {
	const at = (region: string, postalCode = "", city = ""): Address => ({
		firstName: "",
		lastName: "",
		line1: "",
		city,
		region,
		postalCode,
		country: "KE",
	});
	const byId = (id: string) => zones.find((z) => z.id === id) as ShippingZone;

	it("names what the zone matched on", () => {
		expect(zoneMatchReason(at("30", "", "Westlands"), byId("Westlands"))).toBe("area");
		expect(zoneMatchReason(at("", "00100"), byId("CBD"))).toBe("postcode");
		expect(zoneMatchReason(at("30"), byId("Nairobi"))).toBe("region");
		expect(zoneMatchReason(at("30"), byId("Kenya"))).toBe("country");
		expect(zoneMatchReason(at("30"), byId("Lagos"))).toBeNull();
	});
});

describe("admin/shipping/check", () => {
	it("gives the zone checkout picks, and why", async () => {
		const { check } = shop();
		const cases: Array<[Record<string, string>, string, string]> = [
			[{ country: "KE", region: "30", area: " westlands " }, "Westlands", "area"],
			[{ country: "ke", postalCode: "00100" }, "CBD", "postcode"],
			[{ country: "KE", region: "30" }, "Nairobi", "region"],
			[{ country: "KE" }, "Kenya", "country"],
		];
		for (const [input, name, reason] of cases) {
			const res = await check(input);
			expect(res.status).toBe(200);
			expect({ zone: (res.body.zone as { name: string }).name, reason: res.body.reason }).toEqual({
				zone: name,
				reason,
			});
		}
	});

	it("lists the zone's options with pickup borrowed from a wider zone", async () => {
		const { check } = shop();
		const res = await check({ country: "KE", region: "30" });
		expect(optionIds(res.body)).toEqual(["nairobi_delivery", "shop_pickup"]);
	});

	it("offers what checkout's own matching offers, leaving out disabled methods", async () => {
		const { check } = shop();
		const inputs = [
			{ country: "KE", region: "30", area: "Westlands" },
			{ country: "KE", postalCode: "00100" },
			{ country: "KE", region: "30" },
			{ country: "KE" },
			{ country: "NG", region: "LA" },
		];
		for (const input of inputs) {
			const res = await check(input);
			const expected = methodsForAddress(res.body.address as Address, zones, methods);
			expect({ input, ids: optionIds(res.body) }).toEqual({
				input,
				ids: expected?.methods.map((m) => m.id) ?? [],
			});
			expect(optionIds(res.body)).not.toContain("nairobi_off");
		}
	});

	it("prices a weight-based rate at its base, for an empty basket", async () => {
		const { check } = shop();
		const res = await check({ country: "KE", postalCode: "00100" });
		const kes = (
			res.body.currencies as Array<{
				currency: string;
				options: Array<{ methodId: string; amount: { amount: number } }>;
			}>
		)[0];
		expect(kes.options.find((o) => o.methodId === "cbd_courier")?.amount.amount).toBe(25000);
	});

	it("reads a region given by name or full code as its code", async () => {
		const { check } = shop();
		for (const region of ["Lagos", "NG-LA", "la"]) {
			const res = await check({ country: "NG", region });
			expect((res.body.address as Address).region).toBe("LA");
			expect((res.body.zone as { name: string }).name).toBe("Lagos");
			expect(optionIds(res.body)).toEqual(["lagos_delivery"]);
		}
	});

	it("says when no zone matches", async () => {
		const { check } = shop();
		const res = await check({ country: "UG" });
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ zone: null, reason: null, currencies: [] });
	});

	it("lists every currency the shop sells in, empty where no method has a price", async () => {
		const { check } = shop({
			"settings:enabledCurrencies": ["USD", "KES"],
			"settings:defaultCurrency": "EUR",
		});
		const res = await check({ country: "KE" });
		const currencies = res.body.currencies as Currencies;
		expect(currencies.map((c) => c.currency)).toEqual(["EUR", "KES", "USD"]);
		expect(optionIds(res.body, "KES")).toEqual(["kenya_delivery", "shop_pickup"]);
		expect(optionIds(res.body, "USD")).toEqual(["shop_pickup"]);
	});

	it("adds USD, the currency carts start in, when no default is saved", async () => {
		const none = await shop({}).check({ country: "KE" });
		expect((none.body.currencies as Currencies).map((c) => c.currency)).toEqual(["USD"]);
		const enabledOnly = await shop({ "settings:enabledCurrencies": ["KES"] }).check({
			country: "KE",
		});
		expect((enabledOnly.body.currencies as Currencies).map((c) => c.currency)).toEqual([
			"KES",
			"USD",
		]);
	});

	it("refuses bad input with the field named", async () => {
		const { check } = shop();
		const refused: Array<[unknown, string]> = [
			[{ country: "Kenya" }, "country must be a 2-letter ISO-3166 code"],
			[{}, "country must be a 2-letter ISO-3166 code"],
			[{ country: "KE", region: 30 }, "region must be a short text code"],
			[{ country: "KE", region: "x".repeat(65) }, "region must be a short text code"],
			[
				{ country: "KE", postalCode: "<b>" },
				"postalCode must be up to 16 letters, digits, spaces or hyphens",
			],
			[{ country: "KE", area: 5 }, "area must be text"],
			[
				{ country: "KE", postalCode: "1".repeat(17) },
				"postalCode must be up to 16 letters, digits, spaces or hyphens",
			],
			[
				{ country: "KE", area: "<script>" },
				"area must be plain text, without < > or control characters",
			],
			[{ country: "KE", area: "a".repeat(81) }, "area must be at most 80 characters"],
		];
		for (const [input, error] of refused) {
			const res = await check(input);
			expect({ input, status: res.status, error: res.body.error }).toEqual({
				input,
				status: 400,
				error,
			});
		}
	});

	it("only answers POST", async () => {
		const { check } = shop();
		const res = await check(undefined, "GET");
		expect(res.status).toBe(405);
	});

	it("writes nothing", async () => {
		const { check, getCol, kvStore } = shop();
		const snapshot = () =>
			JSON.stringify({
				kv: [...kvStore.entries()],
				zones: [...getCol("shipping_zones").entries()],
				methods: [...getCol("shipping_methods").entries()],
			});
		const before = snapshot();
		await check({ country: "KE", region: "30", area: "Westlands", postalCode: "00100" });
		await check({ country: "UG" });
		expect(snapshot()).toBe(before);
	});
});
