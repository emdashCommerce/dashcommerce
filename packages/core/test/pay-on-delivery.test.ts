/**
 * Orders placed without paying, for a shipping method that allows it: from the
 * shopper's rate options to the order being handed over, through the routes.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { RouteContext } from "emdash";
import { composeOrderReceipt } from "../src/emails/receipt";
import { loadOrder, loadOrderItems } from "../src/orders/create";
import { refundOrder } from "../src/orders/refund";
import { applyOrderStatusChange } from "../src/orders/transition";
import { resetPaymentProviders } from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { CartState, Order, ShippingMethod } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

const huf = (amount: number) => ({ amount, currency: "HUF" });
const address = {
	firstName: "Éva",
	lastName: "Kovács",
	line1: "Fő utca 1.",
	city: "Solt",
	region: "",
	postalCode: "6320",
	country: "HU",
};

function method(overrides: Partial<ShippingMethod> = {}): ShippingMethod {
	return {
		id: "own",
		zoneId: "hu",
		type: "flat_rate",
		title: "Our own van",
		enabled: true,
		order: 0,
		config: { type: "flat_rate", amount: huf(60_000) },
		payOnDelivery: true,
		...overrides,
	};
}

/** No payment provider is set up unless `kv` says so. */
async function shop({
	methods = [method()],
	product = {},
	kv = {},
}: {
	methods?: ShippingMethod[];
	product?: Record<string, unknown>;
	kv?: Record<string, unknown>;
} = {}) {
	const { ctx } = makeRouteContext(kv);
	(ctx as unknown as { content: unknown }).content = {
		async get(collection: string, id: string) {
			if (collection !== "products" || id !== "mug") return null;
			return {
				id,
				status: "published",
				data: {
					title: "Mug",
					type: "simple",
					prices: { HUF: { amount: 500_000 } },
					manage_stock: true,
					stock_quantity: 5,
					...product,
				},
			};
		},
	};
	const storage = ctx.storage as unknown as Record<
		string,
		{ put(id: string, value: unknown): Promise<void>; count(): Promise<number> }
	>;
	await storage.shipping_zones?.put("hu", {
		id: "hu",
		name: "Hungary",
		locations: [{ country: "HU" }],
		order: 0,
	});
	for (const one of methods) await storage.shipping_methods?.put(one.id, one);

	async function call(route: string, input?: Record<string, unknown>) {
		const routeCtx = {
			...ctx,
			request: new Request(`http://test/${route}`, {
				method: input ? "POST" : "GET",
				headers: { Cookie: "dashcommerce_sid=sess", "CF-Connecting-IP": "192.0.2.1" },
			}),
			input,
		} as unknown as RouteContext;
		const handler = (
			sandbox.routes as unknown as Record<
				string,
				{ handler(routeCtx: RouteContext, ctx: unknown): Promise<Response> }
			>
		)[route]?.handler;
		if (!handler) throw new Error(`No route ${route}`);
		const res = await handler(routeCtx, ctx);
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	async function fillCart(quantity = 2, methodId = methods[0]?.id) {
		// A cart is claimed by its session and the millisecond it changed.
		await Bun.sleep(2);
		await ctx.kv.set("settings:defaultCurrency", "HUF");
		await call("cart/items", { productId: "mug", quantity });
		await ctx.kv.set("cart:sess", {
			...((await ctx.kv.get("cart:sess")) as CartState),
			customerEmail: "eva@example.com",
			billingAddress: address,
			shippingAddress: address,
		});
		return call("cart/shipping-method", { methodId });
	}
	const place = () => call("checkout/create-session", { payOnDelivery: true });
	const onlyOrder = async () => {
		const { items } = await (
			ctx.storage as unknown as {
				orders: { query(o: object): Promise<{ items: Array<{ id: string; data: Order }> }> };
			}
		).orders.query({ limit: 10 });
		expect(items).toHaveLength(1);
		return { ...items[0]?.data, id: items[0]?.id } as Order;
	};
	return { ctx, storage, call, fillCart, place, onlyOrder };
}

afterEach(() => resetPaymentProviders());

describe("choosing to pay on delivery", () => {
	it("is offered with the methods that allow it, and kept on the cart", async () => {
		const { fillCart, call, ctx } = await shop({
			methods: [
				method(),
				method({ id: "post", title: "Post", payOnDelivery: undefined }),
				method({
					id: "shop",
					title: "Pick up",
					type: "local_pickup",
					config: { type: "local_pickup" },
				}),
			],
		});
		await fillCart();
		const { body } = await call("cart/shipping-methods");
		const offered = body.options as Array<Record<string, unknown>>;
		expect(Object.fromEntries(offered.map((o) => [o.methodId, o.payOnDelivery]))).toEqual({
			own: true,
			post: undefined,
			shop: true,
		});
		expect(((await ctx.kv.get("cart:sess")) as CartState).shippingMethod?.payOnDelivery).toBe(true);
		await call("cart/shipping-method", { methodId: "post" });
		expect(
			((await ctx.kv.get("cart:sess")) as CartState).shippingMethod?.payOnDelivery,
		).toBeUndefined();
	});

	it("places the order unpaid, without any payment provider set up", async () => {
		const { fillCart, place, onlyOrder, ctx } = await shop();
		await fillCart();
		const placed = await place();
		expect(placed.status).toBe(200);
		expect(placed.body).toMatchObject({ kind: "redirect", payOnDelivery: true });
		expect(placed.body.free).toBeUndefined();

		const order = await onlyOrder();
		expect(order).toMatchObject({
			status: "processing",
			paymentStatus: "pending",
			providerId: "pay_on_delivery",
			total: huf(1_060_000),
			paidTotal: huf(0),
		});
		expect(order.paidAt).toBeUndefined();
		expect(await ctx.kv.get("cart:sess")).toBeNull();

		const again = await place();
		expect(again.status).toBe(400);
		await onlyOrder();
	});

	it("is refused where the method doesn't allow it, whatever the cart says", async () => {
		const { fillCart, place, ctx, storage } = await shop({
			methods: [method({ payOnDelivery: false })],
		});
		await fillCart();
		const cart = (await ctx.kv.get("cart:sess")) as CartState;
		await ctx.kv.set("cart:sess", {
			...cart,
			shippingMethod: { ...cart.shippingMethod, payOnDelivery: true },
		});
		const refused = await place();
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("pay_on_delivery_unavailable");
		expect(await storage.orders?.count()).toBe(0);
	});

	for (const [what, options] of Object.entries({
		"a download in the cart": { line: { isDigital: true } },
		"a vendor's item in the cart": { line: { vendorId: "v1" } },
		"a subscription in the cart": { line: { subscriptionConfig: {} } },
		"Stripe Tax, whose tax isn't in the total yet": { kv: { "settings:taxMode": "stripe_tax" } },
	} as Record<string, { line?: object; kv?: Record<string, unknown> }>)) {
		it(`is not offered with ${what}`, async () => {
			const { fillCart, call, place, ctx, storage } = await shop({ kv: options.kv });
			await fillCart();
			if (options.line) {
				const cart = (await ctx.kv.get("cart:sess")) as CartState;
				const [first] = cart.items;
				await ctx.kv.set("cart:sess", {
					...cart,
					items: [first, { ...first, ...options.line, lineId: "other" }],
				});
			}
			const { body } = await call("cart/shipping-methods");
			const [option] = body.options as Array<Record<string, unknown>>;
			expect(option?.methodId).toBe("own");
			expect(option?.payOnDelivery).toBeUndefined();
			expect((await place()).status).toBe(409);
			expect(await storage.orders?.count()).toBe(0);
		});
	}

	it("needs an email address, and is limited per address", async () => {
		const { fillCart, place, ctx, storage } = await shop();
		await fillCart(1);
		const { customerEmail: _, ...cart } = (await ctx.kv.get("cart:sess")) as CartState;
		await ctx.kv.set("cart:sess", cart);
		const refused = await place();
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("customer_details_required");

		for (let i = 0; i < 3; i += 1) {
			await fillCart(1);
			expect((await place()).status).toBe(200);
		}
		await fillCart(1);
		expect((await place()).status).toBe(429);
		expect(await storage.orders?.count()).toBe(3);
	});

	it("still needs a provider when the shopper pays online", async () => {
		const { fillCart, call } = await shop();
		await fillCart();
		expect((await call("checkout/create-session", {})).status).toBe(500);
	});
});

describe("an order to be paid on delivery", () => {
	async function placed() {
		const made = await shop();
		await made.fillCart();
		expect((await made.place()).status).toBe(200);
		return { ...made, order: await made.onlyOrder() };
	}

	it("is paid once it's completed", async () => {
		const { ctx, order } = await placed();
		await applyOrderStatusChange(ctx, order.id, "completed");
		const done = await loadOrder(ctx, order.id);
		expect(done).toMatchObject({
			status: "completed",
			paymentStatus: "paid",
			paidTotal: huf(1_060_000),
		});
		expect(done?.paidAt).toBeString();
	});

	it("puts the goods back when it's cancelled", async () => {
		const { ctx, order, storage } = await placed();
		const moves = async () => (await storage.inventory_ledger?.count()) ?? 0;
		const before = await moves();
		await applyOrderStatusChange(ctx, order.id, "cancelled");
		expect(await moves()).toBeGreaterThan(before);
		expect((await loadOrder(ctx, order.id))?.paidAt).toBeUndefined();
	});

	it("has nothing to refund before it's paid, and then only records the refund", async () => {
		const { ctx, order } = await placed();
		const refund = (key: string) =>
			refundOrder(ctx, { orderId: order.id, amount: huf(60_000), idempotencyKey: key });
		await expect(refund("early")).rejects.toThrow();
		await applyOrderStatusChange(ctx, order.id, "completed");
		// The harness fails any request to a payment provider.
		await refund("late");
		expect(await loadOrder(ctx, order.id)).toMatchObject({
			paymentStatus: "partially-refunded",
			refundedTotal: huf(60_000),
		});
	});

	it("tells the shopper what is still to pay", async () => {
		const { ctx, order } = await placed();
		const items = await loadOrderItems(ctx, order.id);
		const compose = (o: Order) => composeOrderReceipt({ order: o, items, siteName: "Shop" });
		expect(compose(order).text).toContain("when you get it");
		expect(compose(order).text).not.toContain("Payment received");
		expect(compose({ ...order, paidAt: order.createdAt }).text).toContain("Payment received");
	});
});

describe("the hosted checkout form", () => {
	const form = readFileSync(
		new URL("../src/astro/components/HostedCheckoutForm.astro", import.meta.url),
		"utf8",
	);
	it("starts on paying online, with the choice hidden", () => {
		expect(form).toMatch(/<fieldset id="hc-when"[^>]*hidden>/);
		expect(form).toMatch(/value="now" checked/);
	});

	it("keeps the choice apart from the providers, which paying on delivery hides", () => {
		expect(form).toContain('querySelector<HTMLFieldSetElement>(".hc-provider-choices")');
		expect(form).toContain('<fieldset id="hc-when" class="hc-fieldset hc-when" hidden>');
	});
});
