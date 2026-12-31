/**
 * Counter sales (in-person checkout) through core's real routes, with the
 * mock provider standing in for the gateway. Staff add products, stock is
 * held, the provider is asked for payment, and the order comes through the
 * same path as an online one, marked as a counter sale with the seller.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	type PaymentStatusResult,
	type StartInPersonPaymentInput,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import sandbox from "../src/sandbox-entry";
import type { Order, StockLock } from "../src/types";
import { ADMIN_USER, EDITOR_USER, deliverWebhook, liveStock, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

type Caller = { id: string; email: string; role: number } | undefined;

/** A Kenyan shop whose provider takes phone prompts and card terminals. */
function shop(
	opts: {
		status?: (paymentReference: string) => PaymentStatusResult;
		/** Runs when the provider is asked to start; throw to refuse. */
		onStart?: (input: StartInPersonPaymentInput) => void;
	} = {},
) {
	const started: StartInPersonPaymentInput[] = [];
	let live: PaymentStatusResult = { status: "pending" };
	registerPaymentProvider(
		createMockPaymentProvider({
			paymentStatus: opts.status ?? (() => live),
			inPerson: {
				methods: ["phone", "terminal"],
				terminals: [{ id: "TERM_front", name: "Front till" }],
				onStart: (input) => {
					started.push(input);
					opts.onStart?.(input);
				},
			},
		}),
	);
	const harness = makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:mockSecretKey": "test-key",
		"settings:mockWebhookSecret": "test-secret",
		"settings:defaultCurrency": "KES",
		"settings:storeCountry": "KE",
		"settings:counterSalesEnabled": true,
	});
	return {
		...harness,
		started,
		setLive(next: PaymentStatusResult) {
			live = next;
		},
	};
}

async function call(
	ctx: PluginContext,
	route: string,
	user: Caller,
	opts: { method?: string; query?: string; input?: unknown } = {},
) {
	const routeCtx = {
		...ctx,
		request: new Request(`http://test/${route}${opts.query ?? ""}`, {
			method: opts.method ?? "POST",
		}),
		input: opts.input,
		...(user ? { user } : {}),
	} as unknown as RouteContext;
	const res = (await sandbox.routes[route].handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const PHONE_SALE = {
	lines: [{ productId: "prod_mug", quantity: 2 }],
	method: { type: "phone", phone: "+254 712 345 678" },
};

async function startPhoneSale(ctx: PluginContext, user: Caller = EDITOR_USER) {
	const res = await call(ctx, "admin/counter/sale", user, { input: PHONE_SALE });
	expect(res.status).toBe(200);
	return res.body as { orderDraftId: string; status: string; total: { amount: number } };
}

function status(ctx: PluginContext, draft: string, user: Caller) {
	return call(ctx, "admin/counter/status", user, { method: "GET", query: `?draft=${draft}` });
}

function stock(ctx: PluginContext) {
	return liveStock(ctx, "prod_mug");
}

describe("counter sale: phone", () => {
	it("an Editor starts a phone sale: stock is held and the provider gets the phone", async () => {
		const { ctx, kvStore, started } = shop();
		const sale = await startPhoneSale(ctx);

		expect(sale.status).toBe("pending");
		expect(sale.total.amount).toBe(160_000);
		const lock = kvStore.get(`lock:${sale.orderDraftId}`) as StockLock;
		expect(lock.entries).toEqual([{ productId: "prod_mug", quantity: 2 }]);
		expect(started).toHaveLength(1);
		expect(started[0]).toMatchObject({
			orderDraftId: sale.orderDraftId,
			amount: 160_000,
			currency: "KES",
			method: { type: "phone", phone: "+254712345678" },
			// No customer email given: the seller's own address stands in.
			customer: { email: EDITOR_USER.email, phone: "+254712345678" },
		});
	});

	it("reports pending, then paid with the order number once the webhook arrives", async () => {
		const { ctx, kvStore, getCol, setLive } = shop();
		const sale = await startPhoneSale(ctx);

		expect((await status(ctx, sale.orderDraftId, EDITOR_USER)).body.status).toBe("pending");

		// The customer approves; Paystack-style, the webhook is checked live.
		setLive({ status: "succeeded", amount: 160_000, currency: "KES" });
		const webhook = await deliverWebhook(
			ctx,
			JSON.stringify({
				id: "evt_counter_1",
				type: "charge.succeeded",
				orderDraftId: sale.orderDraftId,
				paymentReference: `mock_counter_${sale.orderDraftId}`,
				// Paystack sends one reference as both.
				checkoutReference: `mock_counter_${sale.orderDraftId}`,
				amount: 160_000,
				currency: "KES",
				email: EDITOR_USER.email,
			}),
			{ "x-mock-signature": "test-secret" },
		);
		expect(await webhook.text()).toContain('"received":true');

		const paid = await status(ctx, sale.orderDraftId, EDITOR_USER);
		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(paid.body).toMatchObject({ status: "paid", orderNumber: order.orderNumber });
		expect(order.channel).toBe("in_person");
		expect(order.soldBy).toBe(EDITOR_USER.id);
		// The admin names the seller, not their user id.
		expect(order.soldByName).toBe(EDITOR_USER.name);
		expect(order.total.amount).toBe(160_000);
		expect(await stock(ctx)).toBe(3);
		expect(kvStore.has(`lock:${sale.orderDraftId}`)).toBe(false);
	});

	it("names a seller with no name by their email", async () => {
		const { ctx, getCol, setLive } = shop();
		const nameless = { ...EDITOR_USER, name: null } as unknown as Caller;
		const res = await call(ctx, "admin/counter/sale", nameless, { input: PHONE_SALE });
		expect(res.status).toBe(200);
		setLive({ status: "succeeded", amount: 160_000, currency: "KES" });
		await status(ctx, res.body.orderDraftId as string, nameless);
		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.soldByName).toBe(EDITOR_USER.email);
	});

	it("creates the order from the status check when the provider confirms first", async () => {
		const { ctx, getCol, setLive } = shop();
		const sale = await startPhoneSale(ctx);
		setLive({ status: "succeeded", amount: 160_000, currency: "KES" });

		const paid = await status(ctx, sale.orderDraftId, EDITOR_USER);
		expect(paid.body.status).toBe("paid");
		expect(getCol("orders").size).toBe(1);
		expect(await stock(ctx)).toBe(3);

		// Asking again, or a late webhook, creates nothing more.
		await status(ctx, sale.orderDraftId, EDITOR_USER);
		expect(getCol("orders").size).toBe(1);
	});

	it("records which variant was sold on the order's item", async () => {
		const { ctx, getCol, setLive, products } = shop();
		Object.assign(products.get("prod_mug")?.data ?? {}, { type: "variable" });
		getCol("product_variants").set("var_blue", {
			id: "var_blue",
			productId: "prod_mug",
			sku: "MUG-BLUE",
			prices: { KES: { amount: 80_000 } },
			stockQuantity: null,
			weightGrams: null,
			attributes: { Colour: "Blue" },
			isActive: true,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: {
				...PHONE_SALE,
				lines: [{ productId: "prod_mug", variantId: "var_blue", quantity: 1 }],
			},
		});
		expect(res.status).toBe(200);
		setLive({ status: "succeeded", amount: 80_000, currency: "KES" });
		await status(ctx, res.body.orderDraftId as string, EDITOR_USER);

		const [item] = [...getCol("order_items").values()];
		expect(item).toMatchObject({ productSku: "MUG-BLUE", attributes: { Colour: "Blue" } });
	});

	it("a declined payment releases the stock and says why", async () => {
		const { ctx, kvStore, getCol, setLive } = shop();
		const sale = await startPhoneSale(ctx);
		setLive({ status: "failed", reason: "Request cancelled by user" });

		const failed = await status(ctx, sale.orderDraftId, EDITOR_USER);
		expect(failed.body).toMatchObject({
			status: "failed",
			failure: "declined",
			reason: "Request cancelled by user",
		});
		expect(kvStore.has(`lock:${sale.orderDraftId}`)).toBe(false);
		expect(getCol("orders").size).toBe(0);
	});

	it("a payment left waiting times out and releases the stock", async () => {
		const { ctx, kvStore } = shop();
		const sale = await startPhoneSale(ctx);
		const key = `counter:${sale.orderDraftId}`;
		const record = kvStore.get(key) as { startedAt: string };
		kvStore.set(key, { ...record, startedAt: new Date(Date.now() - 6 * 60_000).toISOString() });

		const failed = await status(ctx, sale.orderDraftId, EDITOR_USER);
		expect(failed.body).toMatchObject({ status: "failed", failure: "timed_out" });
		expect(kvStore.has(`lock:${sale.orderDraftId}`)).toBe(false);
	});

	it("Retry replaces the earlier hold instead of holding the stock twice", async () => {
		const { ctx, kvStore } = shop();
		const first = await startPhoneSale(ctx);
		const second = await startPhoneSale(ctx);
		expect(kvStore.has(`lock:${first.orderDraftId}`)).toBe(false);
		expect(kvStore.has(`lock:${second.orderDraftId}`)).toBe(true);
	});

	it("a new sale isn't refused for stock the seller's unpaid attempt holds", async () => {
		const { ctx } = shop();
		const first = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, lines: [{ productId: "prod_mug", quantity: 3 }] },
		});
		expect(first.status).toBe(200);
		const next = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, lines: [{ productId: "prod_mug", quantity: 4 }] },
		});
		expect(next.status).toBe(200);
	});

	it("refuses more than the stock on hand", async () => {
		const { ctx, kvStore } = shop();
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, lines: [{ productId: "prod_mug", quantity: 6 }] },
		});
		expect(res.status).toBe(409);
		expect([...kvStore.keys()].some((k) => k.startsWith("lock:"))).toBe(false);
	});

	it("refuses a bare number with no leading 0 or country code", async () => {
		const { ctx, started } = shop();
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, method: { type: "phone", phone: "712345678" } },
		});
		expect(res.status).toBe(400);
		expect(started).toHaveLength(0);
		const local = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, method: { type: "phone", phone: "0712 345 678" } },
		});
		expect(local.status).toBe(200);
	});

	it("refuses a phone number that isn't one", async () => {
		const { ctx, started } = shop();
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, method: { type: "phone", phone: "call me" } },
		});
		expect(res.status).toBe(400);
		expect(started).toHaveLength(0);
	});
});

describe("counter sale: late payments and races", () => {
	function backdate(kvStore: Map<string, unknown>, draft: string) {
		const startedAt = new Date(Date.now() - 6 * 60_000).toISOString();
		const key = `counter:${draft}`;
		const record = kvStore.get(key) as { startedAt: string };
		kvStore.set(key, { ...record, startedAt });
		// The draft's start time too, where the sale recorded one.
		const draftKey = `draft:${draft}`;
		const snapshot = kvStore.get(draftKey) as { cart: { checkoutStartedAt?: string } };
		if (snapshot.cart.checkoutStartedAt) {
			const cart = { ...snapshot.cart, checkoutStartedAt: startedAt };
			kvStore.set(draftKey, { ...snapshot, cart });
		}
	}

	async function terminalSale(ctx: PluginContext) {
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: {
				lines: [{ productId: "prod_mug", quantity: 1 }],
				method: { type: "terminal", terminalId: "TERM_front" },
			},
		});
		expect(res.status).toBe(200);
		return String(res.body.orderDraftId);
	}

	it("a terminal tap after the time-out still becomes the order", async () => {
		const { ctx, kvStore, getCol, setLive } = shop();
		const draft = await terminalSale(ctx);
		backdate(kvStore, draft);
		expect((await status(ctx, draft, EDITOR_USER)).body).toMatchObject({
			status: "failed",
			failure: "timed_out",
		});

		// The customer taps their card at 5:30.
		setLive({ status: "succeeded", amount: 80_000, currency: "KES" });
		const late = await status(ctx, draft, EDITOR_USER);
		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(late.body).toMatchObject({ status: "paid", orderNumber: order.orderNumber });
		expect(order.channel).toBe("in_person");
		expect(await stock(ctx)).toBe(4);
	});

	it("Retry refuses to charge again when the earlier attempt was paid late", async () => {
		const { ctx, kvStore, getCol, started, setLive } = shop();
		const draft = await terminalSale(ctx);
		backdate(kvStore, draft);
		await status(ctx, draft, EDITOR_USER);
		setLive({ status: "succeeded", amount: 80_000, currency: "KES" });

		const retry = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: {
				lines: [{ productId: "prod_mug", quantity: 1 }],
				method: { type: "terminal", terminalId: "TERM_front" },
				retryOf: draft,
			},
		});
		expect(retry.status).toBe(409);
		expect(retry.body.sale).toMatchObject({ status: "paid" });
		expect(started).toHaveLength(1);
		expect(getCol("orders").size).toBe(1);
	});

	describe("a late payment for an attempt the seller already retried", () => {
		/** A shop whose provider answers per attempt, by its counter reference. */
		function perAttemptShop() {
			const paid = new Set<string>();
			const h = shop({
				status: (ref) =>
					paid.has(ref.replace("mock_counter_", ""))
						? { status: "succeeded", amount: 80_000, currency: "KES" }
						: { status: "pending" },
			});
			return { ...h, pay: (draft: string) => paid.add(draft) };
		}

		async function retry(ctx: PluginContext, retryOf?: string) {
			const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
				input: {
					lines: [{ productId: "prod_mug", quantity: 1 }],
					method: { type: "terminal", terminalId: "TERM_front" },
					...(retryOf ? { retryOf } : {}),
				},
			});
			expect(res.status).toBe(200);
			return String(res.body.orderDraftId);
		}

		function orderFor(getCol: (name: string) => Map<string, unknown>, orderNumber: unknown) {
			return Array.from(getCol("orders").values()).find(
				(o) => (o as Order).orderNumber === orderNumber,
			) as Order;
		}

		it("is held as a duplicate of the retry's order", async () => {
			const { ctx, kvStore, getCol, pay } = perAttemptShop();
			const first = await terminalSale(ctx);
			backdate(kvStore, first);
			await status(ctx, first, EDITOR_USER);

			const second = await retry(ctx, first);
			pay(second);
			const paid = await status(ctx, second, EDITOR_USER);
			const kept = orderFor(getCol, paid.body.orderNumber);
			expect(kept.status).toBe("processing");

			// The customer's first tap goes through after all.
			pay(first);
			const late = await status(ctx, first, EDITOR_USER);
			expect(late.body.status).toBe("paid");
			const duplicate = orderFor(getCol, late.body.orderNumber);
			expect(duplicate.status).toBe("on-hold");
			expect(duplicate.metadata?.duplicateOfOrderId).toBe(kept.id);
		});

		it("follows a retry of a retry back to the first attempt", async () => {
			const { ctx, kvStore, getCol, pay } = perAttemptShop();
			const first = await terminalSale(ctx);
			backdate(kvStore, first);
			await status(ctx, first, EDITOR_USER);
			const second = await retry(ctx, first);
			backdate(kvStore, second);
			await status(ctx, second, EDITOR_USER);

			const third = await retry(ctx, second);
			pay(third);
			const kept = orderFor(getCol, (await status(ctx, third, EDITOR_USER)).body.orderNumber);

			pay(first);
			const late = await status(ctx, first, EDITOR_USER);
			const duplicate = orderFor(getCol, late.body.orderNumber);
			expect(duplicate.status).toBe("on-hold");
			expect(duplicate.metadata?.duplicateOfOrderId).toBe(kept.id);
		});

		it("never holds a separate sale by the same seller", async () => {
			const { ctx, kvStore, getCol, pay } = perAttemptShop();
			const first = await terminalSale(ctx);
			backdate(kvStore, first);
			await status(ctx, first, EDITOR_USER);

			// The seller moves on to the next customer: a new sale, not a Retry.
			const next = await retry(ctx);
			pay(next);
			const other = orderFor(getCol, (await status(ctx, next, EDITOR_USER)).body.orderNumber);

			pay(first);
			const late = await status(ctx, first, EDITOR_USER);
			const order = orderFor(getCol, late.body.orderNumber);
			expect(order.status).toBe("processing");
			expect(order.metadata?.duplicateOfOrderId).toBeUndefined();
			expect(other.status).toBe("processing");
		});
	});

	it("the webhook and the status check confirming at once create one order", async () => {
		const { ctx, kvStore, getCol, setLive } = shop();
		const sale = await startPhoneSale(ctx);
		setLive({ status: "succeeded", amount: 160_000, currency: "KES" });

		const [webhook] = await Promise.all([
			deliverWebhook(
				ctx,
				JSON.stringify({
					id: "evt_counter_race",
					type: "charge.succeeded",
					orderDraftId: sale.orderDraftId,
					paymentReference: `mock_counter_${sale.orderDraftId}`,
					// Paystack sends one reference as both.
					checkoutReference: `mock_counter_${sale.orderDraftId}`,
					amount: 160_000,
					currency: "KES",
					email: EDITOR_USER.email,
				}),
				{ "x-mock-signature": "test-secret" },
			),
			status(ctx, sale.orderDraftId, EDITOR_USER),
		]);
		expect(webhook.status).toBe(200);

		const paid = await status(ctx, sale.orderDraftId, EDITOR_USER);
		expect(paid.body.status).toBe("paid");
		expect(getCol("orders").size).toBe(1);
		// The loser stopped before any side effect.
		const customers = Array.from(getCol("customers").values()) as Array<{ ordersCount: number }>;
		expect(customers.map((c) => c.ordersCount)).toEqual([1]);
		expect(kvStore.get("state:orderNumberCounter")).toBe(1001);
		expect(await stock(ctx)).toBe(3);
	});
});

describe("counter sale: terminal", () => {
	it("pushes the amount to the chosen terminal", async () => {
		const { ctx, started } = shop();
		const res = await call(ctx, "admin/counter/sale", ADMIN_USER, {
			input: {
				lines: [{ productId: "prod_ticket", quantity: 1 }],
				method: { type: "terminal", terminalId: "TERM_front" },
				customerEmail: "Fan@Example.com",
			},
		});
		expect(res.status).toBe(200);
		expect(started[0]).toMatchObject({
			amount: 150_000,
			currency: "KES",
			method: { type: "terminal", terminalId: "TERM_front" },
			customer: { email: "fan@example.com" },
		});
	});

	it("refuses a terminal that isn't on the account", async () => {
		const { ctx, started } = shop();
		const res = await call(ctx, "admin/counter/sale", ADMIN_USER, {
			input: { ...PHONE_SALE, method: { type: "terminal", terminalId: "TERM_other" } },
		});
		expect(res.status).toBe(400);
		expect(started).toHaveLength(0);
	});

	it("setup lists the methods and terminals", async () => {
		const { ctx } = shop();
		const res = await call(ctx, "admin/counter/setup", EDITOR_USER, { method: "GET" });
		expect(res.body).toMatchObject({
			available: true,
			currency: "KES",
			methods: ["phone", "terminal"],
			terminals: [{ id: "TERM_front", name: "Front till" }],
		});
	});
});

describe("counter sale: who may sell", () => {
	const SUBSCRIBER = { ...EDITOR_USER, id: "user_sub", role: 10 };
	const CONTRIBUTOR = { ...EDITOR_USER, id: "user_contrib", role: 20 };

	for (const [who, user] of [
		["a Subscriber", SUBSCRIBER],
		["a Contributor", CONTRIBUTOR],
		["a call with no user", undefined],
	] as const) {
		it(`refuses ${who}`, async () => {
			const { ctx, kvStore, started } = shop();
			for (const route of ["admin/counter/sale", "admin/counter/setup", "admin/counter/products"]) {
				const res = await call(ctx, route, user, { input: PHONE_SALE });
				expect(res.status).toBe(403);
			}
			const res = await status(ctx, "0".repeat(32), user);
			expect(res.status).toBe(403);
			expect(started).toHaveLength(0);
			expect([...kvStore.keys()].some((k) => k.startsWith("lock:"))).toBe(false);
		});
	}

	it("refunds stay admin-only for a counter sale", async () => {
		const { ctx, getCol, setLive } = shop();
		const sale = await startPhoneSale(ctx);
		setLive({ status: "succeeded", amount: 160_000, currency: "KES" });
		await status(ctx, sale.orderDraftId, EDITOR_USER);
		const order = Array.from(getCol("orders").entries())[0];
		const routeCtx = {
			request: new Request(`http://test/admin/orders/refund?id=${order?.[0]}`, { method: "POST" }),
			input: { amount: 80_000, currency: "KES" },
			user: EDITOR_USER,
		} as unknown as RouteContext;
		const res = (await adminApiRoutes["admin/orders/refund"].handler(routeCtx, ctx)) as Response;
		expect(res.status).toBe(403);
	});
});

describe("orders list: channel filter", () => {
	it("filters counter sales from online orders", async () => {
		const { ctx, getCol, setLive } = shop();
		const sale = await startPhoneSale(ctx);
		setLive({ status: "succeeded", amount: 160_000, currency: "KES" });
		await status(ctx, sale.orderDraftId, EDITOR_USER);
		const counterId = Array.from(getCol("orders").keys())[0];
		getCol("orders").set("online_order", {
			...(getCol("orders").get(counterId ?? "") as Record<string, unknown>),
			channel: undefined,
			soldBy: undefined,
			orderNumber: "online-1",
			stripePaymentIntentId: "pi_online",
		});

		const list = async (channel: string) => {
			const routeCtx = {
				request: new Request(`http://test/admin/orders?channel=${channel}`, { method: "GET" }),
				user: ADMIN_USER,
			} as unknown as RouteContext;
			const res = (await adminApiRoutes["admin/orders"].handler(routeCtx, ctx)) as Response;
			const body = (await res.json()) as { items: Array<{ id: string }> };
			return body.items.map((o) => o.id);
		};
		expect(await list("in_person")).toEqual([counterId]);
		expect(await list("online")).toEqual(["online_order"]);
	});
});

describe("counter sale: the customer", () => {
	/** Pay a counter sale through the status check, with sent emails recorded. */
	async function paidSale(input: Record<string, unknown>) {
		const h = shop();
		const sent: Array<{ to: string; text?: string; html?: string }> = [];
		(h.ctx as unknown as { email: unknown }).email = {
			async send(msg: { to: string; text?: string; html?: string }) {
				sent.push(msg);
			},
		};
		const res = await call(h.ctx, "admin/counter/sale", EDITOR_USER, { input });
		expect(res.status).toBe(200);
		h.setLive({ status: "succeeded", amount: 160_000, currency: "KES" });
		const draft = res.body.orderDraftId as string;
		expect((await status(h.ctx, draft, EDITOR_USER)).body.status).toBe("paid");
		const order = Array.from(h.getCol("orders").values())[0] as Order;
		const customers = Array.from(h.getCol("customers").values()) as Array<{
			email: string;
			phone?: string;
			ordersCount: number;
		}>;
		return { ...h, order, customers, sent };
	}

	it("uses the customer's email for the order, the customer record and the receipt", async () => {
		const { order, customers, sent, started } = await paidSale({
			...PHONE_SALE,
			customerEmail: "Fan@Example.com",
		});
		expect(order.customerEmail).toBe("fan@example.com");
		expect(customers.map((c) => c.email)).toEqual(["fan@example.com"]);
		expect(sent.map((m) => m.to)).toEqual(["fan@example.com"]);
		expect(started[0]?.customer.email).toBe("fan@example.com");
		// The order's name is the counter's stand-in, not the customer's.
		expect(sent[0]?.text).toStartWith("Hi,\n");
		expect(sent[0]?.text).not.toContain("Counter");
		expect(sent[0]?.html).not.toContain("Hi Counter");
	});

	it("without an email, records a walk-in and leaves the seller's record and inbox alone", async () => {
		const { order, customers, sent, started } = await paidSale(PHONE_SALE);
		expect(order.customerEmail).toBe("walk-in@counter.invalid");
		expect(customers.map((c) => c.email)).toEqual(["walk-in@counter.invalid"]);
		expect(customers.some((c) => c.email === EDITOR_USER.email)).toBe(false);
		// The shared walk-in record keeps no one's phone; the order does.
		expect(customers[0]?.phone).toBeUndefined();
		expect(order.billingAddress.phone).toBe("+254712345678");
		expect(sent).toEqual([]);
		// The provider still needs an email to take the payment.
		expect(started[0]?.customer.email).toBe(EDITOR_USER.email);
	});

	it("keeps the walk-in when the provider's webhook carries the seller's email", async () => {
		const { ctx, getCol, setLive } = shop();
		const sale = await startPhoneSale(ctx);
		setLive({ status: "succeeded", amount: 160_000, currency: "KES" });
		await deliverWebhook(
			ctx,
			JSON.stringify({
				id: "evt_walk_in",
				type: "charge.succeeded",
				orderDraftId: sale.orderDraftId,
				paymentReference: `mock_counter_${sale.orderDraftId}`,
				// Paystack sends one reference as both.
				checkoutReference: `mock_counter_${sale.orderDraftId}`,
				amount: 160_000,
				currency: "KES",
				email: EDITOR_USER.email,
			}),
			{ "x-mock-signature": "test-secret" },
		);
		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.customerEmail).toBe("walk-in@counter.invalid");
	});

	it("takes an optional customer phone on a terminal sale", async () => {
		const { ctx, started } = shop();
		const res = await call(ctx, "admin/counter/sale", ADMIN_USER, {
			input: {
				lines: [{ productId: "prod_ticket", quantity: 1 }],
				method: { type: "terminal", terminalId: "TERM_front" },
				customerPhone: "0712 345 678",
			},
		});
		expect(res.status).toBe(200);
		expect(started[0]?.customer.phone).toBe("0712345678");

		const bad = await call(ctx, "admin/counter/sale", ADMIN_USER, {
			input: {
				lines: [{ productId: "prod_ticket", quantity: 1 }],
				method: { type: "terminal", terminalId: "TERM_front" },
				customerPhone: "call me",
			},
		});
		expect(bad.status).toBe(400);
	});
});

describe("counter sale: the provider refuses the stand-in email", () => {
	/** Paystack's answer to an address it won't take, such as a dev sign-in's. */
	const refuseEmail = (input: StartInPersonPaymentInput) => {
		if (input.customer.email === EDITOR_USER.email) throw new Error("Invalid Email Address Passed");
	};

	it("asks for the customer's email when none was entered", async () => {
		const { ctx, kvStore } = shop({ onStart: refuseEmail });
		const before = await stock(ctx);
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, { input: PHONE_SALE });
		expect(res.status).toBe(400);
		expect((res.body.error as { message: string }).message).toBe(
			"Enter the customer's email to take this payment, or add a shop email for walk-in sales in Settings.",
		);
		// Nothing is left held.
		expect([...kvStore.keys()].some((k) => k.startsWith("lock:"))).toBe(false);
		expect(await stock(ctx)).toBe(before);
	});

	it("passes on the provider's own message when the customer's email was entered", async () => {
		const { ctx } = shop({
			onStart: () => {
				throw new Error("Invalid Email Address Passed");
			},
		});
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, customerEmail: "fan@example.com" },
		});
		expect(res.status).toBe(502);
		expect((res.body.error as { message: string }).message).toContain("Invalid Email Address Passed");
	});

	it("doesn't swallow other refusals", async () => {
		const { ctx } = shop({
			onStart: () => {
				throw new Error("Insufficient balance");
			},
		});
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, { input: PHONE_SALE });
		expect(res.status).toBe(502);
		expect((res.body.error as { message: string }).message).toContain("Insufficient balance");
	});
});

describe("counter sale: the shop email stands in for a walk-in", () => {
	it("gives the provider the shop email from Settings, not the seller's", async () => {
		const { ctx, kvStore, started, getCol, setLive } = shop();
		kvStore.set("settings:storeEmail", "shop@example.com");
		const sale = await startPhoneSale(ctx);
		expect(started[0]?.customer.email).toBe("shop@example.com");

		// Still a walk-in: no receipt, and the order goes to the walk-in customer.
		const sent: string[] = [];
		(ctx as unknown as { email: unknown }).email = {
			async send(msg: { to: string }) {
				sent.push(msg.to);
			},
		};
		setLive({ status: "succeeded", amount: 160_000, currency: "KES" });
		expect((await status(ctx, sale.orderDraftId, EDITOR_USER)).body.status).toBe("paid");
		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.customerEmail).toBe("walk-in@counter.invalid");
		expect(sent).toEqual([]);
	});

	it("sells when the seller's own email is one the provider refuses", async () => {
		const devSeller = { ...EDITOR_USER, email: "dev@emdash.local" };
		const { ctx, kvStore, started } = shop({
			onStart: (input) => {
				if (input.customer.email.endsWith(".local")) throw new Error('"email" must be a valid email');
			},
		});
		kvStore.set("settings:storeEmail", "shop@example.com");
		const res = await call(ctx, "admin/counter/sale", devSeller, { input: PHONE_SALE });
		expect(res.status).toBe(200);
		expect(started[0]?.customer.email).toBe("shop@example.com");
	});

	it("the customer's own email still comes first", async () => {
		const { ctx, kvStore, started } = shop();
		kvStore.set("settings:storeEmail", "shop@example.com");
		await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, customerEmail: "fan@example.com" },
		});
		expect(started[0]?.customer.email).toBe("fan@example.com");
	});

	it("only an admin can set the shop email, and it must be an email", async () => {
		const { ctx, kvStore } = shop();
		const post = async (user: Caller, input: unknown) => {
			const routeCtx = {
				...ctx,
				request: new Request("http://test/admin/settings", { method: "POST" }),
				input,
				...(user ? { user } : {}),
			} as unknown as RouteContext;
			return (await adminApiRoutes["admin/settings"].handler(routeCtx, ctx)) as Response;
		};
		expect((await post(EDITOR_USER, { storeEmail: "shop@example.com" })).status).toBe(403);
		expect((await post(ADMIN_USER, { storeEmail: "not an email" })).status).toBe(400);
		expect((await post(ADMIN_USER, { storeEmail: " Shop@Example.com " })).status).toBe(200);
		expect(kvStore.get("settings:storeEmail")).toBe("shop@example.com");
	});
});

describe("counter sale: currency", () => {
	/** A shop with USD turned on as well, and a mug priced in both. */
	function twoCurrencyShop() {
		const h = shop();
		h.kvStore.set("settings:enabledCurrencies", ["KES", "USD", "EUR"]);
		return h;
	}

	async function addUsdPrice(ctx: PluginContext) {
		const mug = (await ctx.content?.get("products", "prod_mug")) as {
			data: { prices: Record<string, { amount: number }> };
		};
		mug.data.prices.USD = { amount: 1200 };
	}

	it("setup lists the enabled currencies that have priced products, the default first", async () => {
		const { ctx } = twoCurrencyShop();
		// USD is turned on and taken by the provider, but nothing is priced in it.
		const before = await call(ctx, "admin/counter/setup", EDITOR_USER, { method: "GET" });
		expect(before.body).toMatchObject({ currency: "KES", currencies: ["KES"] });
		await addUsdPrice(ctx);
		const res = await call(ctx, "admin/counter/setup", EDITOR_USER, { method: "GET" });
		// EUR is turned on but the provider doesn't take it.
		expect(res.body).toMatchObject({ currency: "KES", currencies: ["KES", "USD"] });
	});

	it("offers the phone prompt only in a currency the provider declares for it", async () => {
		const { ctx } = twoCurrencyShop();
		await addUsdPrice(ctx);
		// As Paystack declares it: M-PESA prompts in KES only.
		registerPaymentProvider({
			...createMockPaymentProvider({
				inPerson: {
					methods: ["phone", "terminal"],
					terminals: [{ id: "TERM_front", name: "Front till" }],
				},
			}),
			inPersonCurrencies: { phone: ["KES"] },
		}, { override: true });
		const kes = await call(ctx, "admin/counter/setup", EDITOR_USER, { method: "GET" });
		expect(kes.body.methods).toEqual(["phone", "terminal"]);
		const usd = await call(ctx, "admin/counter/setup", EDITOR_USER, {
			method: "GET",
			query: "?currency=USD",
		});
		expect(usd.body).toMatchObject({ currency: "USD", methods: ["terminal"] });

		const refused = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, currency: "USD" },
		});
		expect(refused.status).toBe(400);
	});

	it("sells in USD when asked, at the USD price", async () => {
		const { ctx, started } = twoCurrencyShop();
		await addUsdPrice(ctx);
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: {
				lines: [{ productId: "prod_mug", quantity: 2 }],
				method: { type: "terminal", terminalId: "TERM_front" },
				currency: "USD",
			},
		});
		expect(res.status).toBe(200);
		expect(started[0]).toMatchObject({ amount: 2400, currency: "USD" });
	});

	it("refuses a currency that isn't turned on in Settings", async () => {
		const { ctx, kvStore, started } = shop();
		kvStore.set("settings:enabledCurrencies", ["KES"]);
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: { ...PHONE_SALE, currency: "USD" },
		});
		expect(res.status).toBe(400);
		expect((res.body.error as { message: string }).message).toBe("USD isn't turned on in Settings.");
		expect(started).toHaveLength(0);
	});

	it("with no currencies listed in Settings, sells in any the provider takes, as before", async () => {
		const { ctx, started } = shop();
		await addUsdPrice(ctx);
		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, {
			input: {
				lines: [{ productId: "prod_mug", quantity: 1 }],
				method: { type: "terminal", terminalId: "TERM_front" },
				currency: "USD",
			},
		});
		expect(res.status).toBe(200);
		expect(started[0]).toMatchObject({ amount: 1200, currency: "USD" });
	});
});

describe("counter sale: refusals", () => {
	it("hides every counter route while counter sales are off", async () => {
		const { ctx, kvStore, started } = shop();
		kvStore.set("settings:counterSalesEnabled", false);
		for (const route of ["admin/counter/sale", "admin/counter/setup", "admin/counter/products"]) {
			expect((await call(ctx, route, ADMIN_USER, { input: PHONE_SALE })).status).toBe(404);
		}
		expect((await status(ctx, "0".repeat(32), ADMIN_USER)).status).toBe(404);
		expect(started).toHaveLength(0);
	});

	it("refuses a vendor's product when no method splits the payment, and leaves it out of the list", async () => {
		const { ctx, products, started } = shop();
		const mug = products.get("prod_mug");
		if (!mug) throw new Error("no mug");
		mug.data = { ...mug.data, vendor_id: "vendor_1" };

		const res = await call(ctx, "admin/counter/sale", EDITOR_USER, { input: PHONE_SALE });
		expect(res.status).toBe(409);
		expect(JSON.stringify(res.body)).toContain("belongs to a vendor");
		expect(started).toHaveLength(0);

		const list = await call(ctx, "admin/counter/products", EDITOR_USER, { method: "GET" });
		const ids = (list.body.items as Array<{ productId: string }>).map((p) => p.productId);
		expect(ids).not.toContain("prod_mug");
	});

	it("makes no order when the provider's answer doesn't match the sale", async () => {
		const { ctx, getCol, setLive } = shop();
		const sale = await startPhoneSale(ctx);
		// Paid, but less than the sale's total.
		setLive({ status: "succeeded", amount: 100, currency: "KES" });

		const res = await status(ctx, sale.orderDraftId, EDITOR_USER);
		expect(res.body.status).toBe("pending");
		expect(getCol("orders").size).toBe(0);
	});
});
