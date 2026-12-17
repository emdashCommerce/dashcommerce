import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { cartKey } from "../src/cart/store";
import { money, zero } from "../src/money";
import { cartRoutes } from "../src/routes/cart";
import { calculateRates, resolveShippingRates } from "../src/shipping/calculate";
import {
	listShippingRateProviders,
	liveMethodId,
	mixMethodId,
	registerShippingRateProvider,
	resetShippingRateProviders,
	shippingCartHash,
	type ShippingRateProvider,
} from "../src/shipping/rate-provider";
import { requoteShipping } from "../src/shipping/requote";
import type { Address, CartLineItem, CartState, ShippingMethod } from "../src/types";

afterEach(() => {
	resetShippingRateProviders();
});

function usd(n: number) {
	return money("USD", n);
}

function addr(): Address {
	return {
		firstName: "Ada",
		lastName: "Lovelace",
		line1: "1 St",
		city: "NYC",
		region: "NY",
		postalCode: "10001",
		country: "US",
	};
}

function line(
	partial: Partial<CartLineItem> & { lineId: string; productId: string },
): CartLineItem {
	return {
		quantity: 1,
		unitPrice: usd(2000),
		lineSubtotal: usd(2000),
		title: partial.productId,
		isDigital: false,
		...partial,
	};
}

function cart(items: CartLineItem[]): CartState {
	const now = "2026-04-03T00:00:00.000Z";
	return {
		sessionId: "sess_ship",
		currency: "USD",
		items,
		coupons: [],
		taxLines: [],
		subtotal: usd(items.reduce((s, i) => s + i.lineSubtotal.amount, 0)),
		discountTotal: zero("USD"),
		shippingTotal: zero("USD"),
		taxTotal: zero("USD"),
		total: usd(items.reduce((s, i) => s + i.lineSubtotal.amount, 0)),
		shippingAddress: addr(),
		createdAt: now,
		updatedAt: now,
	};
}

function flat(id: string, amount: number): ShippingMethod {
	return {
		id,
		zoneId: "us",
		type: "flat_rate",
		title: id,
		enabled: true,
		order: 0,
		config: { type: "flat_rate", amount: usd(amount) },
	};
}

function ctx(kv = new Map<string, unknown>()): PluginContext {
	const logs: unknown[] = [];
	return {
		kv: {
			async get<T>(key: string) {
				return (kv.get(key) as T) ?? null;
			},
			async set(key: string, value: unknown) {
				kv.set(key, value);
			},
			async delete(key: string) {
				kv.delete(key);
			},
		},
		http: { fetch: async () => new Response(null, { status: 500 }) },
		log: {
			warn: (...args: unknown[]) => logs.push(args),
			info: () => {},
			error: () => {},
			debug: () => {},
		},
		storage: {},
	} as unknown as PluginContext;
}

function podProvider(opts: {
	quote: ShippingRateProvider["quoteRates"];
	productIds?: string[];
}): ShippingRateProvider {
	const owned = new Set(opts.productIds ?? ["prod_pod"]);
	return {
		id: "pod",
		label: "POD",
		claimsItems: (items) => items.filter((i) => owned.has(i.productId)),
		quoteRates: opts.quote,
	};
}

describe("shipping rate providers", () => {
	it("leaves merchant-only carts on calculateRates", async () => {
		const methods = [flat("standard", 500)];
		const c = cart([line({ lineId: "a", productId: "prod_hat" })]);
		const options = await resolveShippingRates({ ctx: ctx(), cart: c, methods });
		expect(options).toEqual(calculateRates({ items: c.items, currency: "USD", methods }));
	});

	it("returns live rates when the provider owns the whole cart", async () => {
		registerShippingRateProvider(
			podProvider({
				quote: async () => [{ methodId: "ground", label: "Ground", amount: usd(800) }],
			}),
		);
		const options = await resolveShippingRates({
			ctx: ctx(),
			cart: cart([line({ lineId: "p", productId: "prod_pod", variantId: "var_m" })]),
			methods: [flat("standard", 500)],
		});
		expect(options).toEqual([
			{
				methodId: liveMethodId("pod", "ground"),
				label: "Ground",
				amount: usd(800),
			},
		]);
	});

	it("does not let a vendor's free-shipping coupon make the platform's live rates free", async () => {
		const told: boolean[] = [];
		registerShippingRateProvider(
			podProvider({
				quote: async (input) => {
					told.push(Boolean(input.couponsGiveFreeShipping));
					return [{ methodId: "ground", label: "Ground", amount: usd(800) }];
				},
			}),
		);
		const c = {
			...cart([line({ lineId: "p", productId: "prod_pod", variantId: "var_m" })]),
			coupons: [{ code: "V-FREE", freeShipping: true, vendorId: "v1" }],
		} as unknown as CartState;
		await resolveShippingRates({ ctx: ctx(), cart: c, methods: [flat("standard", 500)] });
		expect(told).toEqual([false]);
	});

	it("offers nothing when the store has no method for its own physical lines", async () => {
		registerShippingRateProvider(
			podProvider({
				quote: async () => [{ methodId: "ground", label: "Ground", amount: usd(800) }],
			}),
		);
		const options = await resolveShippingRates({
			ctx: ctx(),
			cart: cart([
				line({ lineId: "m", productId: "prod_hat" }),
				line({ lineId: "p", productId: "prod_pod", variantId: "var_m" }),
			]),
			methods: [],
		});
		expect(options).toEqual([]);
	});

	it("keys cached quotes on what the provider is told", async () => {
		const base = cart([line({ lineId: "p", productId: "prod_pod" })]);
		const vendorCoupon = {
			...base,
			coupons: [{ code: "V", freeShipping: true, vendorId: "v1" }],
		} as unknown as CartState;
		const storeCoupon = {
			...base,
			coupons: [{ code: "S", freeShipping: true }],
		} as unknown as CartState;
		// A vendor's coupon does not change the platform's quote; the store's does.
		expect(await shippingCartHash(vendorCoupon, addr())).toBe(await shippingCartHash(base, addr()));
		expect(await shippingCartHash(storeCoupon, addr())).not.toBe(
			await shippingCartHash(base, addr()),
		);
		// Providers get the whole address, so every part of it changes the key.
		expect(await shippingCartHash(base, { ...addr(), city: "Albany" })).not.toBe(
			await shippingCartHash(base, addr()),
		);
	});

	it("combines merchant rates with provider rates on mixed carts", async () => {
		registerShippingRateProvider(
			podProvider({
				quote: async () => [
					{ methodId: "ground", label: "POD Ground", amount: usd(800) },
					{ methodId: "prio", label: "POD Priority", amount: usd(1400) },
				],
			}),
		);
		const methods = [flat("standard", 500)];
		const options = await resolveShippingRates({
			ctx: ctx(),
			cart: cart([
				line({ lineId: "m", productId: "prod_hat" }),
				line({ lineId: "p", productId: "prod_pod", variantId: "var_m" }),
			]),
			methods,
		});
		expect(options.map((o) => o.methodId).sort()).toEqual(
			[
				mixMethodId("standard", liveMethodId("pod", "ground")),
				mixMethodId("standard", liveMethodId("pod", "prio")),
			].sort(),
		);
		const ground = options.find((o) => o.label === "standard + POD Ground");
		expect(ground?.amount).toEqual(usd(1300));
	});

	it("falls back to the merchant flat rate when the provider times out", async () => {
		registerShippingRateProvider(
			podProvider({
				quote: () => new Promise(() => {}),
			}),
		);
		const methods = [flat("standard", 500)];
		const c = cart([line({ lineId: "p", productId: "prod_pod" })]);
		const options = await resolveShippingRates({
			ctx: ctx(),
			cart: c,
			methods,
			timeoutMs: 20,
		});
		expect(options).toEqual(
			calculateRates({
				items: c.items,
				currency: "USD",
				methods,
			}),
		);
	});

	it("caches successful quotes per cart hash", async () => {
		let calls = 0;
		registerShippingRateProvider(
			podProvider({
				quote: async () => {
					calls += 1;
					return [{ methodId: "ground", label: "Ground", amount: usd(800) }];
				},
			}),
		);
		const kv = new Map<string, unknown>();
		const c = cart([line({ lineId: "p", productId: "prod_pod" })]);
		const methods = [flat("standard", 500)];
		await resolveShippingRates({ ctx: ctx(kv), cart: c, methods });
		await resolveShippingRates({ ctx: ctx(kv), cart: c, methods });
		expect(calls).toBe(1);
		expect([...kv.keys()].some((k) => k.startsWith("shipquote:"))).toBe(true);
	});

	it("requotes a live method through requoteShipping", async () => {
		registerShippingRateProvider(
			podProvider({
				quote: async () => [{ methodId: "ground", label: "Ground", amount: usd(900) }],
			}),
		);
		const methods = [flat("standard", 500)];
		const c: CartState = {
			...cart([line({ lineId: "p", productId: "prod_pod" })]),
			shippingMethod: {
				id: liveMethodId("pod", "ground"),
				label: "Ground",
				amount: usd(800),
			},
		};
		const pluginCtx = ctx();
		(pluginCtx.storage as { shipping_zones: unknown; shipping_methods: unknown }).shipping_zones = {
			query: async () => ({
				items: [
					{
						id: "us",
						data: {
							id: "us",
							name: "US",
							locations: [{ country: "US" }],
							order: 0,
						},
					},
				],
			}),
		};
		(pluginCtx.storage as { shipping_methods: unknown }).shipping_methods = {
			query: async () => ({
				items: methods.map((m) => ({ id: m.id, data: m })),
			}),
		};
		const next = await requoteShipping(pluginCtx, c);
		expect(next.shippingMethod?.amount).toEqual(usd(900));
		expect(next.shippingMethod?.id).toBe(liveMethodId("pod", "ground"));
	});

	it("refuses a duplicate register without override", () => {
		registerShippingRateProvider(podProvider({ quote: async () => [] }));
		expect(() => registerShippingRateProvider(podProvider({ quote: async () => [] }))).toThrow(
			/already registered/,
		);
		expect(listShippingRateProviders()).toHaveLength(1);
	});

	it("returns no options when the provider owns items and quotes none", async () => {
		registerShippingRateProvider(podProvider({ quote: async () => [] }));
		const options = await resolveShippingRates({
			ctx: ctx(),
			cart: cart([line({ lineId: "p", productId: "prod_pod" })]),
			methods: [flat("standard", 500)],
		});
		expect(options).toEqual([]);
	});

	it("falls back to the merchant flat rate when the provider throws", async () => {
		registerShippingRateProvider(
			podProvider({
				quote: async () => {
					throw new Error("printify down");
				},
			}),
		);
		const methods = [flat("standard", 500)];
		const c = cart([line({ lineId: "p", productId: "prod_pod" })]);
		const options = await resolveShippingRates({ ctx: ctx(), cart: c, methods });
		expect(options).toEqual(
			calculateRates({
				items: c.items,
				currency: "USD",
				methods,
			}),
		);
	});

	it("does not let a provider claim digital lines", async () => {
		registerShippingRateProvider(
			podProvider({
				productIds: ["prod_pod", "prod_ebook"],
				quote: async ({ items }) => {
					expect(items.every((i) => !i.isDigital)).toBe(true);
					return [{ methodId: "ground", label: "Ground", amount: usd(800) }];
				},
			}),
		);
		const options = await resolveShippingRates({
			ctx: ctx(),
			cart: cart([
				line({ lineId: "p", productId: "prod_pod" }),
				line({ lineId: "d", productId: "prod_ebook", isDigital: true }),
			]),
			methods: [flat("standard", 500)],
		});
		expect(options).toEqual([
			{
				methodId: liveMethodId("pod", "ground"),
				label: "Ground",
				amount: usd(800),
			},
		]);
	});
});

describe("cart shipping routes with a live provider", () => {
	const sid = "sess-pod";

	function ctxWith(c: CartState, methods: ShippingMethod[]) {
		const kv = new Map<string, unknown>([[cartKey(sid), c]]);
		const rows = <T>(items: Array<T & { id: string }>) => ({
			async query() {
				return { items: items.map((data) => ({ id: data.id, data })) };
			},
		});
		return {
			kv: {
				async get(k: string) {
					return kv.get(k) ?? null;
				},
				async set(k: string, v: unknown) {
					kv.set(k, v);
				},
				async delete(k: string) {
					return kv.delete(k);
				},
				async list() {
					return [];
				},
			},
			http: { fetch: async () => new Response(null, { status: 500 }) },
			storage: {
				shipping_zones: rows([
					{
						id: "us",
						name: "US",
						locations: [{ country: "US" }],
						order: 0,
					},
				]),
				shipping_methods: rows(methods),
			},
			log: { debug() {}, info() {}, warn() {}, error() {} },
		} as unknown as PluginContext;
	}

	function routeCtx(path: string, input: unknown, method: string): RouteContext {
		return {
			input,
			request: new Request(`http://test${path}`, {
				method,
				headers: { cookie: `dashcommerce_sid=${sid}` },
			}),
			requestMeta: { ip: null, userAgent: null, referer: null, geo: null },
		} as unknown as RouteContext;
	}

	it("lists live method ids from POST /cart/shipping-methods", async () => {
		registerShippingRateProvider(
			podProvider({
				quote: async () => [{ methodId: "ground", label: "Ground", amount: usd(800) }],
			}),
		);
		const c = { ...cart([line({ lineId: "p", productId: "prod_pod" })]), sessionId: sid };
		const res = await cartRoutes["cart/shipping-methods"].handler(
			routeCtx("/cart/shipping-methods", {}, "POST"),
			ctxWith(c, [flat("standard", 500)]),
		);
		expect(res).toBeInstanceOf(Response);
		if (!(res instanceof Response)) return;
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			options: Array<{ methodId: string; amount: { amount: number } }>;
		};
		expect(body.options.map((o) => o.methodId)).toEqual([liveMethodId("pod", "ground")]);
		expect(body.options[0]?.amount.amount).toBe(800);
	});

	it("accepts a live method id on POST /cart/shipping-method", async () => {
		registerShippingRateProvider(
			podProvider({
				quote: async () => [{ methodId: "ground", label: "Ground", amount: usd(800) }],
			}),
		);
		const c = { ...cart([line({ lineId: "p", productId: "prod_pod" })]), sessionId: sid };
		const res = await cartRoutes["cart/shipping-method"].handler(
			routeCtx("/cart/shipping-method", { methodId: liveMethodId("pod", "ground") }, "POST"),
			ctxWith(c, [flat("standard", 500)]),
		);
		expect(res).toBeInstanceOf(Response);
		if (!(res instanceof Response)) return;
		expect(res.status).toBe(200);
		const body = (await res.json()) as { cart: CartState };
		expect(body.cart.shippingMethod?.id).toBe(liveMethodId("pod", "ground"));
		expect(body.cart.shippingMethod?.amount.amount).toBe(800);
	});
});
