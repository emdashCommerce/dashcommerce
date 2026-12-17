import { describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { money, zero } from "../src/money";
import { emitOrderPaid } from "../src/orders/integration-events";
import { extensionApiRoutes } from "../src/routes/extension-api";
import type { Order, OrderItem, ProductVariant } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

const SECRET = "test-extension-secret-value";

function usd(amount: number) {
	return money("USD", amount);
}

function sampleOrder(): Order {
	const now = "2026-04-02T10:00:00.000Z";
	return {
		id: "ord_ext",
		orderNumber: "1002",
		status: "processing",
		paymentStatus: "paid",
		customerId: "cus_1",
		customerEmail: "ada@example.com",
		currency: "USD",
		billingAddress: {
			firstName: "Ada",
			lastName: "Lovelace",
			line1: "1 St",
			city: "NYC",
			region: "NY",
			country: "US",
			postalCode: "10001",
		},
		shippingAddress: {
			firstName: "Ada",
			lastName: "Lovelace",
			line1: "1 St",
			city: "NYC",
			region: "NY",
			country: "US",
			postalCode: "10001",
		},
		subtotal: usd(2999),
		discountTotal: zero("USD"),
		shippingTotal: usd(500),
		taxTotal: zero("USD"),
		total: usd(3499),
		paidTotal: usd(3499),
		refundedTotal: zero("USD"),
		taxLines: [],
		couponCodes: [],
		stripePaymentIntentId: "pi_ext",
		createdAt: now,
		updatedAt: now,
		paidAt: now,
	};
}

function sampleItem(): OrderItem {
	return {
		id: "item_1",
		orderId: "ord_ext",
		productId: "prod_tee",
		variantId: "var_m_black",
		sku: "TEE-M-BLACK",
		name: "Logo Tee",
		attributes: { Size: "M", Colour: "Black" },
		quantity: 1,
		unitPrice: usd(2999),
		lineSubtotal: usd(2999),
		discountAmount: zero("USD"),
		taxAmount: zero("USD"),
		total: usd(2999),
		isDigital: false,
	};
}

async function call(
	route: keyof typeof extensionApiRoutes,
	opts: {
		url: string;
		method?: string;
		secret?: string | null;
		kvSecret?: string | null;
		input?: unknown;
		setup?: (h: ReturnType<typeof makeRouteContext>) => void | Promise<void>;
	},
) {
	const initial: Record<string, unknown> = {};
	if (opts.kvSecret !== null) {
		initial["settings:extensionSecret"] = opts.kvSecret ?? SECRET;
	}
	const h = makeRouteContext(initial);
	await opts.setup?.(h);
	const headers = new Headers();
	if (opts.secret !== null) {
		headers.set("x-dashcommerce-extension-secret", opts.secret ?? SECRET);
	}
	if (opts.input !== undefined) headers.set("content-type", "application/json");
	const request = new Request(opts.url, {
		method: opts.method ?? "GET",
		headers,
		body: opts.input !== undefined ? JSON.stringify(opts.input) : undefined,
	});
	const routeCtx = { ...h.ctx, request, input: opts.input } as unknown as RouteContext;
	const res = (await extensionApiRoutes[route].handler(routeCtx, h.ctx)) as Response;
	return { res, h, body: await res.json() };
}

describe("extension API auth", () => {
	it("returns 503 when the secret is not configured", async () => {
		const { res, body } = await call("extension/orders", {
			url: "http://test/extension/orders",
			kvSecret: null,
			secret: "anything-long-enough",
		});
		expect(res.status).toBe(503);
		expect((body as { error: string }).error).toBe("extension_secret_not_configured");
	});

	it("returns 401 without the header", async () => {
		const { res } = await call("extension/orders", {
			url: "http://test/extension/orders",
			secret: null,
		});
		expect(res.status).toBe(401);
	});

	it("returns 401 with the wrong secret", async () => {
		const { res } = await call("extension/orders", {
			url: "http://test/extension/orders",
			secret: "wrong-secret-value-xx",
		});
		expect(res.status).toBe(401);
	});

	it("accepts Authorization Bearer", async () => {
		const h = makeRouteContext({ "settings:extensionSecret": SECRET });
		h.getCol("orders").set("ord_ext", sampleOrder());
		const request = new Request("http://test/extension/orders", {
			headers: { authorization: `Bearer ${SECRET}` },
		});
		const routeCtx = { ...h.ctx, request, input: undefined } as unknown as RouteContext;
		const res = (await extensionApiRoutes["extension/orders"].handler(routeCtx, h.ctx)) as Response;
		expect(res.status).toBe(200);
	});
});

describe("extension order + events + variants", () => {
	it("returns the order with items for a draft at the provider", async () => {
		const { res, body } = await call("extension/orders/item", {
			url: "http://test/extension/orders/item?id=ord_ext",
			setup: (h) => {
				h.getCol("orders").set("ord_ext", sampleOrder());
				h.getCol("order_items").set("item_1", sampleItem());
			},
		});
		expect(res.status).toBe(200);
		const payload = body as { order: Order; items: OrderItem[] };
		expect(payload.order.orderNumber).toBe("1002");
		expect(payload.order.shippingAddress.country).toBe("US");
		expect(payload.items).toHaveLength(1);
		expect(payload.items[0]?.variantId).toBe("var_m_black");
		expect(payload.items[0]?.sku).toBe("TEE-M-BLACK");
	});

	it("lists orders changed since a timestamp", async () => {
		const { res, body } = await call("extension/orders", {
			url: "http://test/extension/orders?since=2026-04-02T00:00:00.000Z",
			setup: (h) => {
				h.getCol("orders").set("ord_ext", sampleOrder());
				h.getCol("orders").set("ord_old", {
					...sampleOrder(),
					id: "ord_old",
					updatedAt: "2026-01-01T00:00:00.000Z",
				});
			},
		});
		expect(res.status).toBe(200);
		const items = (body as { items: Order[] }).items;
		expect(items.map((o) => o.id)).toEqual(["ord_ext"]);
	});

	it("lists outbox events", async () => {
		const { res, body } = await call("extension/events", {
			url: "http://test/extension/events?type=order.paid",
			setup: async (h) => {
				await emitOrderPaid(h.ctx, sampleOrder());
			},
		});
		expect(res.status).toBe(200);
		const items = (body as { items: Array<{ type: string; orderId: string }> }).items;
		expect(items.some((e) => e.type === "order.paid" && e.orderId === "ord_ext")).toBe(true);
	});

	it("lists a product's variants including inactive", async () => {
		const variant: ProductVariant = {
			id: "var_m_black",
			productId: "prod_tee",
			sku: "TEE-M-BLACK",
			prices: { USD: { amount: 2999 } },
			stockQuantity: 4,
			weightGrams: 200,
			attributes: { Size: "M", Colour: "Black" },
			isActive: false,
			createdAt: "2026-04-02T00:00:00.000Z",
			updatedAt: "2026-04-02T00:00:00.000Z",
		};
		const { res, body } = await call("extension/products/variants", {
			url: "http://test/extension/products/variants?productId=prod_tee",
			setup: (h) => {
				h.getCol("product_variants").set(variant.id, variant);
			},
		});
		expect(res.status).toBe(200);
		const items = (body as { items: ProductVariant[] }).items;
		expect(items).toHaveLength(1);
		expect(items[0]?.isActive).toBe(false);
	});
});

describe("extension fulfill", () => {
	it("marks the order completed with tracking and keeps the status rules", async () => {
		const { res, body } = await call("extension/orders/fulfill", {
			url: "http://test/extension/orders/fulfill",
			method: "POST",
			input: {
				orderId: "ord_ext",
				trackingNumber: "1Z999",
				trackingCarrier: "UPS",
				trackingUrl: "https://www.ups.com/track?tracknum=1Z999",
			},
			setup: (h) => {
				h.getCol("orders").set("ord_ext", sampleOrder());
				h.getCol("order_items").set("item_1", sampleItem());
			},
		});
		expect(res.status).toBe(200);
		const order = (body as { order: Order }).order;
		expect(order.status).toBe("completed");
		expect(order.completedAt).toBeTruthy();
		expect(order.tracking?.trackingNumber).toBe("1Z999");
		expect(order.tracking?.carrier).toBe("UPS");
	});

	it("rejects an illegal transition", async () => {
		const { res } = await call("extension/orders/fulfill", {
			url: "http://test/extension/orders/fulfill",
			method: "POST",
			input: { orderId: "ord_ext" },
			setup: (h) => {
				h.getCol("orders").set("ord_ext", { ...sampleOrder(), status: "cancelled" });
			},
		});
		expect(res.status).toBe(400);
	});

	it("returns 404 for a missing order", async () => {
		const { res } = await call("extension/orders/fulfill", {
			url: "http://test/extension/orders/fulfill",
			method: "POST",
			input: { orderId: "missing" },
		});
		expect(res.status).toBe(404);
	});
});
