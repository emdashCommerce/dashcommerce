/**
 * Shipping zones can list delivery areas (towns, districts or estates), so
 * a shop can charge Westlands one rate and the rest of Nairobi another.
 * The shopper's area is the address's city. Driven through the real cart
 * and admin routes.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PluginContext, RouteContext } from "emdash";
import sandbox from "../src/sandbox-entry";
import { areaMatches, parseAreaList } from "../src/shipping/areas";
import { pickZone, zoneAreas } from "../src/shipping/calculate";
import type { Address, CartState, ShippingMethod, ShippingZone } from "../src/types";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

const kes = (amount: number) => ({ amount, currency: "KES" });

function zone(id: string, name: string, locations: ShippingZone["locations"], order = 0) {
	return {
		id,
		data: {
			id,
			name,
			locations,
			order,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		} satisfies ShippingZone,
	};
}

function flatRate(id: string, zoneId: string, title: string, amount: number) {
	return {
		id,
		data: {
			id,
			zoneId,
			type: "flat_rate",
			title,
			enabled: true,
			config: { type: "flat_rate", amount: kes(amount) },
			order: 0,
		} satisfies ShippingMethod,
	};
}

/**
 * Kenya-wide, Nairobi City (county 30) and Westlands/Kilimani in Nairobi,
 * all at the same order, the area zone stored last: it must still win.
 */
const nairobiZones = [
	zone("zone_ke", "Kenya", [{ country: "KE" }]),
	zone("zone_nbo", "Nairobi", [{ country: "KE", regions: ["30"] }]),
	zone("zone_west", "Westlands", [
		{ country: "KE", regions: ["30"], areas: ["Westlands", "Kilimani"] },
	]),
];
const nairobiMethods = [
	flatRate("ship_ke", "zone_ke", "Kenya delivery", 50000),
	flatRate("ship_nbo", "zone_nbo", "Nairobi delivery", 30000),
	flatRate("ship_west", "zone_west", "Westlands delivery", 15000),
];

type Routes = Record<string, { handler: (r: RouteContext, c: PluginContext) => unknown }>;
const routes = sandbox.routes as unknown as Routes;

function shop(zones = nairobiZones, methods = nairobiMethods) {
	const { ctx, getCol } = makeRouteContext({});
	for (const z of zones) getCol("shipping_zones").set(z.id, z.data);
	for (const m of methods) getCol("shipping_methods").set(m.id, m.data);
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

async function newCart(ctx: { kv: { set(k: string, v: unknown): Promise<void> } }) {
	const sessionId = `sess_${Math.random()}`;
	await ctx.kv.set(`cart:${sessionId}`, { ...ticketCart(sessionId), shippingAddress: undefined });
	return sessionId;
}

async function ratesFor(location: Record<string, unknown>, s = shop()) {
	const sessionId = await newCart(s.ctx);
	const loc = await s.call("cart/shipping-location", sessionId, location);
	expect(loc.status).toBe(200);
	const rates = await s.call("cart/shipping-methods", sessionId);
	const options = rates.body.options as Array<{ methodId: string }>;
	return {
		cart: (loc.body as { cart: CartState }).cart,
		methods: options.map((o) => o.methodId),
	};
}

function address(region: string, city: string, postalCode = ""): Address {
	return { firstName: "", lastName: "", line1: "", city, region, postalCode, country: "KE" };
}

describe("rates by area through the cart routes", () => {
	it("gives Westlands, in any case or spacing, the Westlands rate", async () => {
		for (const area of ["Westlands", "westlands ", "  WESTLANDS"]) {
			expect((await ratesFor({ country: "KE", region: "30", area })).methods).toEqual([
				"ship_west",
			]);
		}
	});

	it("gives another Nairobi area, or none, the county rate", async () => {
		expect((await ratesFor({ country: "KE", region: "30", area: "Karen" })).methods).toEqual([
			"ship_nbo",
		]);
		expect((await ratesFor({ country: "KE", region: "30", area: "" })).methods).toEqual([
			"ship_nbo",
		]);
		expect((await ratesFor({ country: "KE", region: "30" })).methods).toEqual(["ship_nbo"]);
	});

	it("stores the area, tidied, as the shipping address's city", async () => {
		const { cart } = await ratesFor({ country: "KE", region: "30", area: "  Kilimani   Estate " });
		expect(cart.shippingAddress?.city).toBe("Kilimani Estate");
	});

	it("keeps the city when no area is sent", async () => {
		const s = shop();
		const sessionId = await newCart(s.ctx);
		await s.call("cart/shipping-location", sessionId, {
			country: "KE",
			region: "30",
			area: "Westlands",
		});
		const again = await s.call("cart/shipping-location", sessionId, {
			country: "KE",
			region: "30",
		});
		expect((again.body as { cart: CartState }).cart.shippingAddress?.city).toBe("Westlands");
	});

	it("needs the region too when the location lists one", async () => {
		// Westlands typed under another county is not the Nairobi Westlands.
		expect((await ratesFor({ country: "KE", region: "", area: "Westlands" })).methods).toEqual([
			"ship_ke",
		]);
	});

	it("takes the area as the city on the address and contact routes", async () => {
		const s = shop();
		const sessionId = await newCart(s.ctx);
		const res = await s.call("cart/shipping-address", sessionId, {
			address: { ...address("30", "Typed town"), firstName: "A", lastName: "B", line1: "1 Road" },
			area: "Westlands",
		});
		expect(res.status).toBe(200);
		expect((res.body as { cart: CartState }).cart.shippingAddress?.city).toBe("Westlands");
		const contact = await s.call("cart/contact", sessionId, {
			email: "a@example.com",
			shippingAddress: {
				...address("30", "Typed town"),
				firstName: "A",
				lastName: "B",
				line1: "1 Road",
			},
			area: "Kilimani",
		});
		expect(contact.status).toBe(200);
		expect((contact.body as { cart: CartState }).cart.shippingAddress?.city).toBe("Kilimani");
		const rates = await s.call("cart/shipping-methods", sessionId);
		expect((rates.body.options as Array<{ methodId: string }>).map((o) => o.methodId)).toEqual([
			"ship_west",
		]);
	});

	it("refuses a bad area on all three routes and stores nothing", async () => {
		const s = shop();
		const sessionId = await newCart(s.ctx);
		const full = { ...address("30", ""), firstName: "A", lastName: "B", line1: "1 Road" };
		const cases: Array<[string, unknown, string]> = [
			["cart/shipping-location", { country: "KE", area: 5 }, "area must be text"],
			[
				"cart/shipping-location",
				{ country: "KE", area: "<b>Westlands</b>" },
				"area must be plain text, without < > or control characters",
			],
			[
				"cart/shipping-address",
				{ address: full, area: "x".repeat(81) },
				"area must be at most 80 characters",
			],
			[
				"cart/contact",
				{ shippingAddress: full, area: "West\tlands" },
				"area must be plain text, without < > or control characters",
			],
		];
		for (const [path, input, error] of cases) {
			const res = await s.call(path, sessionId, input);
			expect(res.status).toBe(400);
			expect(res.body.error).toBe(error);
		}
		const cart = (await s.ctx.kv.get(`cart:${sessionId}`)) as CartState;
		expect(cart.shippingAddress).toBeUndefined();
	});
});

describe("area matching", () => {
	const zones = nairobiZones.map((z) => z.data);

	it("folds accents, case and spaces", () => {
		expect(areaMatches("Malaga", ["Málaga"])).toBe(true);
		expect(areaMatches(" málaga ", ["MALAGA"])).toBe(true);
		expect(areaMatches("", ["Westlands"])).toBe(false);
		expect(areaMatches(undefined, ["Westlands"])).toBe(false);
	});

	it("ranks an area above a postcode at the same order, and a lower order first", () => {
		const both = [
			zone("pc", "CBD", [{ country: "KE", postcodes: ["00100"] }]).data,
			zone("area", "Westlands", [{ country: "KE", areas: ["Westlands"] }]).data,
		];
		expect(pickZone(address("", "Westlands", "00100"), both)?.id).toBe("area");
		const earlier = [{ ...both[0], order: -1 }, both[1]];
		expect(pickZone(address("", "Westlands", "00100"), earlier)?.id).toBe("pc");
	});

	it("needs both the postcode and the area when a location lists both", () => {
		const both = [
			zone("both", "Both", [{ country: "KE", postcodes: ["00100"], areas: ["Westlands"] }]).data,
		];
		expect(pickZone(address("", "Westlands", "00100"), both)?.id).toBe("both");
		expect(pickZone(address("", "Westlands", "00200"), both)).toBeNull();
		expect(pickZone(address("", "Karen", "00100"), both)).toBeNull();
	});

	it("lists areas by country and region, sorted, without repeats", () => {
		const more = [
			...zones,
			zone("z2", "More", [
				{ country: "KE", regions: ["30"], areas: ["westlands", "Kileleshwa"] },
				{ country: "KE", areas: ["Karen"] },
				{ country: "ng", areas: ["Lekki"] },
			]).data,
		];
		expect(zoneAreas(more)).toEqual({
			KE: { country: ["Karen"], regions: { "30": ["Kileleshwa", "Kilimani", "Westlands"] } },
			NG: { country: ["Lekki"], regions: {} },
		});
	});
});

describe("cart/shipping-regions", () => {
	it("lists the areas zones name", async () => {
		const res = await shop().call("cart/shipping-regions", "s", undefined, "GET");
		expect(res.body.areas).toEqual({
			KE: { country: [], regions: { "30": ["Kilimani", "Westlands"] } },
		});
	});

	it("lists no areas when no zone names any", async () => {
		const res = await shop([zone("zone_ke", "Kenya", [{ country: "KE" }])], []).call(
			"cart/shipping-regions",
			"s",
			undefined,
			"GET",
		);
		expect(res.body.areas).toEqual({});
	});
});

describe("areas in the admin zone routes", () => {
	async function saveZone(locations: unknown) {
		const { call } = shop([], []);
		return call("admin/shipping/zones", "admin", { name: "Westlands", locations });
	}

	it("stores areas tidied, once each", async () => {
		const res = await saveZone([
			{
				country: "KE",
				regions: ["30"],
				areas: [" Westlands ", "westlands", "Kilimani  Estate", ""],
			},
		]);
		expect(res.status).toBe(201);
		expect((res.body.zone as ShippingZone).locations).toEqual([
			{ country: "KE", regions: ["30"], areas: ["Westlands", "Kilimani Estate"] },
		]);
	});

	it("refuses bad lists with the country named", async () => {
		const notArray = await saveZone([{ country: "KE", areas: "Westlands" }]);
		expect(notArray.status).toBe(400);
		expect(notArray.body.error).toBe("KE: areas must be an array of strings");
		const markup = await saveZone([{ country: "KE", areas: ["<script>"] }]);
		expect(markup.status).toBe(400);
		expect(markup.body.error).toBe(
			"KE: area '<script>' must be plain text, without < > or control characters",
		);
		const many = await saveZone([
			{ country: "KE", areas: Array.from({ length: 201 }, (_, i) => `Area ${i}`) },
		]);
		expect(many.status).toBe(400);
		expect(many.body.error).toBe("KE: list at most 200 areas per country");
	});

	it("updates a zone's areas", async () => {
		const { call } = shop([], []);
		const created = await call("admin/shipping/zones", "admin", {
			name: "Westlands",
			locations: [{ country: "KE", areas: ["Westlands"] }],
		});
		const id = (created.body.zone as ShippingZone).id;
		const patched = await call(
			`admin/shipping/zones/item?id=${id}`,
			"admin",
			{ locations: [{ country: "KE", areas: ["Westlands", "Kilimani"] }] },
			"PATCH",
		);
		expect(patched.status).toBe(200);
		expect((patched.body.zone as ShippingZone).locations).toEqual([
			{ country: "KE", areas: ["Westlands", "Kilimani"] },
		]);
	});

	it("keeps a zone without areas as it was", async () => {
		const res = await saveZone([{ country: "KE", regions: ["30"] }, { country: "UG" }]);
		expect((res.body.zone as ShippingZone).locations).toEqual([
			{ country: "KE", regions: ["30"] },
			{ country: "UG" },
		]);
		expect(parseAreaList([])).toEqual({ ok: true, value: [] });
	});
});

describe("the hosted checkout form", () => {
	const form = readFileSync(
		fileURLToPath(new URL("../src/astro/components/HostedCheckoutForm.astro", import.meta.url)),
		"utf8",
	);

	it("has a labelled area select, hidden until areas apply", () => {
		expect(form).toMatch(
			/<label class="hc-label" id="hc-area-field" hidden>\s*<span>\{t\("checkout.area", text\)\}<\/span>\s*<select id="hc-area"/,
		);
		expect(form).toContain("areaSelect.required = areas.length > 0;");
		expect(form).toContain('"Somewhere else", AREA_ELSEWHERE');
		expect(form).toContain('areaElsewhere: t("checkout.areaElsewhere", text),');
	});

	it("sends the area with the location and the address, and shows it as the town", () => {
		expect(form).toContain("...(area === null ? {} : { area })");
		expect(form).toContain("...(delivered && chosenArea() ? { area: chosenArea() } : {}),");
		expect(form).toContain("syncCity();");
		expect(form).toContain("city.readOnly = true;");
	});
});
