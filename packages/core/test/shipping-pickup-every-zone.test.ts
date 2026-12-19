/**
 * Pickup set once on a country-wide zone stays on offer where a narrower
 * zone sets the delivery rate: checkout offers the picked zone's methods,
 * then the pickups of every other zone that covers the address.
 */

import { describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import sandbox from "../src/sandbox-entry";
import { methodsForAddress } from "../src/shipping/calculate";
import { requoteShipping } from "../src/shipping/requote";
import type { Address, CartState, ShippingMethod, ShippingZone } from "../src/types";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

const kes = (amount: number) => ({ amount, currency: "KES" });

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

function flatRate(id: string, zoneId: string, title: string, amount: number): ShippingMethod {
	return {
		id,
		zoneId,
		type: "flat_rate",
		title,
		enabled: true,
		config: { type: "flat_rate", amount: kes(amount) },
		order: 0,
	};
}

function pickup(id: string, zoneId: string, title: string, enabled: boolean | 1 = true) {
	return {
		id,
		zoneId,
		type: "local_pickup",
		title,
		enabled: enabled as boolean,
		config: {
			type: "local_pickup",
			pickup: { location: "Shop 4, Westlands", hours: "Mon–Sat, 9am–5pm" },
		},
		order: 0,
	} satisfies ShippingMethod;
}

/** Kenya-wide delivery and pickup; Nairobi City (KE-30) has its own delivery. */
const zones = [
	zone("zone_ke", [{ country: "KE" }]),
	zone("zone_nbo", [{ country: "KE", regions: ["30"] }]),
];
const methods: ShippingMethod[] = [
	flatRate("ship_ke", "zone_ke", "Upcountry delivery", 50000),
	pickup("pick_ke", "zone_ke", "Collect from our shop"),
	flatRate("ship_nbo", "zone_nbo", "Nairobi delivery", 25000),
];

const address = (region: string): Address => ({
	firstName: "",
	lastName: "",
	line1: "",
	city: "",
	postalCode: "",
	country: "KE",
	region,
});

const ids = (r: { methods: ShippingMethod[] } | null) => r?.methods.map((m) => m.id);

describe("methodsForAddress", () => {
	it("adds a broader zone's pickup after the picked zone's methods", () => {
		const r = methodsForAddress(address("30"), zones, methods);
		expect(r?.zone.id).toBe("zone_nbo");
		expect(ids(r)).toEqual(["ship_nbo", "pick_ke"]);
	});

	it("never adds a broader zone's delivery methods", () => {
		expect(ids(methodsForAddress(address("30"), zones, methods))).not.toContain("ship_ke");
	});

	it("leaves the country-wide zone as it was", () => {
		expect(ids(methodsForAddress(address("31"), zones, methods))).toEqual(["ship_ke", "pick_ke"]);
	});

	it("returns null when no zone covers the address", () => {
		expect(methodsForAddress({ ...address(""), country: "UG" }, zones, methods)).toBeNull();
	});

	it("skips pickups of zones that don't cover the address", () => {
		const more = [...zones, zone("zone_coast", [{ country: "KE", regions: ["1"] }])];
		const r = methodsForAddress(address("30"), more, [
			...methods,
			pickup("pick_coast", "zone_coast", "Mombasa shop"),
		]);
		expect(ids(r)).toEqual(["ship_nbo", "pick_ke"]);
	});

	it("drops a pickup whose title the picked zone already offers, ignoring case and spaces", () => {
		const copied = [...methods, pickup("pick_nbo", "zone_nbo", "  collect FROM our  shop ")];
		expect(ids(methodsForAddress(address("30"), zones, copied))).toEqual(["ship_nbo", "pick_nbo"]);
	});

	it("leaves out disabled pickups and reads a stored 1 as enabled", () => {
		const off = methods.map((m) => (m.id === "pick_ke" ? { ...m, enabled: false } : m));
		expect(ids(methodsForAddress(address("30"), zones, off))).toEqual(["ship_nbo"]);
		const one = methods.map((m) =>
			m.id === "pick_ke" ? { ...m, enabled: 1 as unknown as boolean } : m,
		);
		expect(ids(methodsForAddress(address("30"), zones, one))).toEqual(["ship_nbo", "pick_ke"]);
	});

	it("shows a title once across broader zones, and never folds untitled pickups", () => {
		const more = [zone("zone_ea", [{ country: "KE" }, { country: "UG" }], 5), ...zones];
		const sameTitle = methodsForAddress(address("30"), more, [
			...methods,
			pickup("pick_ea", "zone_ea", "Collect from our shop"),
		]);
		expect(ids(sameTitle)).toEqual(["ship_nbo", "pick_ke"]);
		const untitled = methodsForAddress(address("30"), more, [
			...methods.filter((m) => m.id !== "pick_ke"),
			pickup("pick_ke", "zone_ke", ""),
			pickup("pick_ea", "zone_ea", ""),
		]);
		expect(ids(untitled)).toEqual(["ship_nbo", "pick_ke", "pick_ea"]);
	});

	it("orders pickups of several broader zones by zone order", () => {
		const more = [zone("zone_ea", [{ country: "KE" }, { country: "UG" }], 5), ...zones];
		const r = methodsForAddress(address("30"), more, [
			pickup("pick_ea", "zone_ea", "Kampala depot"),
			...methods,
		]);
		expect(ids(r)).toEqual(["ship_nbo", "pick_ke", "pick_ea"]);
	});
});

function routeContext(
	ctx: unknown,
	path: string,
	sessionId: string,
	input: unknown,
	method = "POST",
) {
	return {
		...(ctx as object),
		request: new Request(`http://test/${path}`, {
			method,
			headers: { Cookie: `dashcommerce_sid=${sessionId}` },
		}),
		input,
	} as unknown as RouteContext;
}

function shop(zoneList = zones, methodList = methods) {
	const { ctx, getCol } = makeRouteContext({});
	for (const z of zoneList) getCol("shipping_zones").set(z.id, z);
	for (const m of methodList) getCol("shipping_methods").set(m.id, m);
	const call = async (path: string, sessionId: string, input: unknown = {}, method = "POST") => {
		const res = (await sandbox.routes[path].handler(
			routeContext(ctx, path, sessionId, input, method),
			ctx,
		)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	};
	return { ctx, call };
}

async function nairobiCart(zoneList = zones, methodList = methods) {
	const { ctx, call } = shop(zoneList, methodList);
	// A physical cart: the delivery list and the re-quote skip digital ones.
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
		shippingAddress: undefined,
	});
	const loc = await call("cart/shipping-location", sessionId, { country: "KE", region: "30" });
	expect(loc.status).toBe(200);
	return { ctx, call, sessionId };
}

describe("through the cart routes", () => {
	it("lists the country-wide pickup, with its details, for a Nairobi cart", async () => {
		const { call, sessionId } = await nairobiCart();
		const res = await call("cart/shipping-methods", sessionId, {}, "GET");
		const options = res.body.options as Array<{ methodId: string; pickup?: unknown }>;
		expect(options.map((o) => o.methodId)).toEqual(["ship_nbo", "pick_ke"]);
		expect(options[1].pickup).toEqual({ location: "Shop 4, Westlands", hours: "Mon–Sat, 9am–5pm" });
	});

	it("lets a Nairobi cart choose that pickup, and not the upcountry rate", async () => {
		const { call, sessionId } = await nairobiCart();
		const chosen = await call("cart/shipping-method", sessionId, { methodId: "pick_ke" });
		expect(chosen.status).toBe(200);
		expect((chosen.body.cart as CartState).shippingMethod?.id).toBe("pick_ke");
		const refused = await call("cart/shipping-method", sessionId, { methodId: "ship_ke" });
		expect(refused.status).toBe(409);
	});

	it("keeps the chosen pickup through a re-quote", async () => {
		const { ctx, call, sessionId } = await nairobiCart();
		const chosen = await call("cart/shipping-method", sessionId, { methodId: "pick_ke" });
		const cart = chosen.body.cart as CartState;
		const requoted = await requoteShipping(ctx as never, cart);
		expect(requoted.shippingMethod?.id).toBe("pick_ke");
		expect(requoted.shippingMethod?.pickup?.location).toBe("Shop 4, Westlands");
	});

	it("lists a county served only by a broader zone's pickup as a destination", async () => {
		// The Nairobi zone's only rate is in USD, so on its own it offers a
		// KES cart nothing; the Kenya pickup still serves it.
		const usdOnly = [
			pickup("pick_ke", "zone_ke", "Collect from our shop"),
			{
				...flatRate("ship_nbo", "zone_nbo", "Nairobi delivery", 2000),
				config: { type: "flat_rate", amount: { amount: 2000, currency: "USD" } },
			} as ShippingMethod,
		];
		const { call, sessionId } = await nairobiCart(zones, usdOnly);
		const res = await call("cart/delivery", sessionId, {}, "GET");
		expect(res.body.destinations).toEqual([
			{ country: "KE", anyRegion: true, regions: ["30"], excludedRegions: [] },
		]);
	});
});
