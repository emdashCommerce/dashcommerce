/**
 * Each press of Pay starts a new checkout attempt, and the earlier ones
 * aren't stopped at the provider. When an earlier attempt is paid after a
 * later one from the same cart already was (a slow M-PESA prompt approved
 * after the shopper paid again), its order goes on hold as a duplicate of
 * the first, with no download links, instead of becoming a second normal
 * order.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { renderToStaticMarkup } from "react-dom/server";
import { HoldReasonsNotice, holdReasons } from "../src/admin/pages/OrderDetailPage";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import sandbox from "../src/sandbox-entry";
import type { CartState, Order } from "../src/types";
import { ADMIN_USER, deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const kes = (amount: number) => ({ amount, currency: "KES" });
const whsec = "whsec_test_late_duplicate";

async function stripeSignature(payload: string): Promise<string> {
	const t = Math.floor(Date.now() / 1000);
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(whsec),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
	return `t=${t},v1=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Let the clock move on, so "started before it was paid" is never a tie. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * A shop selling one downloadable, stock-tracked print with plenty in
 * stock, so both payments can take stock and the test stays about the hold.
 */
function shop(provider: "stripe" | "mock" = "stripe") {
	let created = 0;
	const harness = makeRouteContext(
		provider === "stripe"
			? {
					"settings:paymentProvider": "stripe",
					"settings:checkoutMode": "embedded",
					"settings:stripeSecretKey": "sk_test_x",
					"settings:stripeWebhookSecret": whsec,
				}
			: {
					"settings:paymentProvider": "mock",
					"settings:checkoutMode": "hosted",
					"settings:mockSecretKey": "k",
					"settings:mockWebhookSecret": "test-secret",
				},
		async (url, init) => {
			if (url.includes("/v1/payment_intents") && init?.method === "POST") {
				created += 1;
				const params = new URLSearchParams(String(init.body ?? ""));
				return new Response(
					JSON.stringify({
						id: `pi_${created}`,
						client_secret: `pi_${created}_secret`,
						amount: Number(params.get("amount")),
						currency: params.get("currency"),
						status: "requires_payment_method",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			throw new Error(`Unexpected request: ${url}`);
		},
	);
	const { ctx, getCol, kvStore } = harness;
	(ctx as unknown as { content: unknown }).content = {
		async get(collection: string, id: string) {
			if (collection !== "products" || id !== "prod_print") return null;
			return {
				id: "prod_print",
				status: "published",
				data: {
					title: "Numbered print",
					type: "simple",
					prices: { KES: { amount: 50000 } },
					manage_stock: true,
					stock_quantity: 10,
					is_virtual: true,
					is_downloadable: true,
					downloadable_files: [{ name: "print.pdf", url: "https://files.example/print.pdf" }],
				},
			};
		},
	};

	async function fillCart(sessionId: string) {
		const address = {
			firstName: "A",
			lastName: "B",
			line1: "Ngong Road",
			city: "Nairobi",
			region: "",
			postalCode: "",
			country: "KE",
		};
		await ctx.kv.set(`cart:${sessionId}`, {
			sessionId,
			currency: "KES",
			customerEmail: "buyer@example.com",
			billingAddress: address,
			shippingAddress: address,
			items: [
				{
					lineId: "l1",
					productId: "prod_print",
					quantity: 1,
					title: "Numbered print",
					isDigital: true,
					unitPrice: kes(50000),
					lineSubtotal: kes(50000),
				},
			],
			coupons: [],
			taxLines: [],
			subtotal: kes(50000),
			discountTotal: kes(0),
			shippingTotal: kes(0),
			taxTotal: kes(0),
			total: kes(50000),
			createdAt: "2026-12-19T08:00:00.000Z",
			updatedAt: "2026-12-19T08:00:00.000Z",
		} as unknown as CartState);
	}

	/** Press Pay: returns the new attempt's draft id. */
	async function startAttempt(sessionId: string): Promise<{ draftId: string; ref: string }> {
		const route = provider === "stripe" ? "checkout/create-intent" : "checkout/create-session";
		const routeCtx = {
			...ctx,
			request: new Request(`http://test/${route}`, {
				method: "POST",
				headers: { Cookie: `dashcommerce_sid=${sessionId}` },
			}),
			input: {},
		} as unknown as RouteContext;
		const res = (await sandbox.routes[route].handler(routeCtx, ctx)) as Response;
		const body = (await res.json()) as Record<string, unknown>;
		expect(res.status).toBe(200);
		return {
			draftId: body.orderDraftId as string,
			ref: (body.paymentIntentId ?? body.sessionId ?? `pi_${created}`) as string,
		};
	}

	/** The provider confirms an attempt's payment by webhook. */
	async function pay(attempt: { draftId: string; ref: string }, received = 50000): Promise<Order> {
		let res: Response;
		if (provider === "stripe") {
			const payload = JSON.stringify({
				id: `evt_${attempt.ref}`,
				type: "payment_intent.succeeded",
				data: {
					object: {
						id: attempt.ref,
						amount: 50000,
						amount_received: received,
						currency: "kes",
						status: "succeeded",
						metadata: { orderDraftId: attempt.draftId },
					},
				},
			});
			res = await deliverWebhook(ctx, payload, {
				"stripe-signature": await stripeSignature(payload),
			});
		} else {
			res = await deliverWebhook(
				ctx,
				JSON.stringify({
					id: `evt_${attempt.draftId}`,
					type: "charge.succeeded",
					orderDraftId: attempt.draftId,
					paymentReference: `pay_${attempt.draftId}`,
					checkoutReference: `mock_ref_${attempt.draftId}`,
					amount: received,
					currency: "KES",
					email: "buyer@example.com",
				}),
				{ "x-mock-signature": "ok" },
				"http://test/checkout/webhook?provider=mock",
			);
		}
		expect(res.status).toBe(200);
		const order = [...getCol("orders").values()].find(
			(o) => (o as unknown as Order).metadata?.orderDraftId === attempt.draftId,
		) as unknown as Order | undefined;
		if (!order) throw new Error(`No order for ${attempt.draftId}: ${await res.text()}`);
		return order;
	}

	const grantsFor = (orderId: string) =>
		[...getCol("download_grants").values()].filter(
			(g) => (g as { orderId: string }).orderId === orderId,
		);

	return { ctx, kvStore, getCol, fillCart, startAttempt, pay, grantsFor };
}

for (const provider of ["stripe", "mock"] as const) {
	const flow =
		provider === "stripe"
			? "create-intent and Stripe's webhook"
			: "hosted checkout (mock provider)";

	describe(`a late payment for a replaced checkout, through ${flow}`, () => {
		it("goes on hold as a duplicate of the order already paid, with no download links", async () => {
			const s = shop(provider);
			if (provider === "mock") registerPaymentProvider(createMockPaymentProvider());
			await s.fillCart("sess_a");
			const a = await s.startAttempt("sess_a");
			await tick();
			const b = await s.startAttempt("sess_a");
			const first = await s.pay(b);
			await tick();
			const late = await s.pay(a);

			expect(first.status).toBe("processing");
			expect(s.grantsFor(first.id)).toHaveLength(1);
			expect(late.status).toBe("on-hold");
			expect(late.metadata?.duplicateOfOrderId).toBe(first.id);
			expect(s.grantsFor(late.id)).toHaveLength(0);
			// Stock is taken as usual; a full refund with Restock items puts it back.
			const levels = [...s.getCol("stock_levels").values()] as Array<{ onHand: number }>;
			expect(levels.map((l) => l.onHand)).toEqual([8]);
			// The record stays on the first order.
			expect(s.kvStore.get("cart-paid:sess_a")).toMatchObject({ orderId: first.id });
		});

		it("leaves the record on the first order, so a purchase started after it isn't caught", async () => {
			const s = shop(provider);
			if (provider === "mock") registerPaymentProvider(createMockPaymentProvider());
			await s.fillCart("sess_a");
			const a = await s.startAttempt("sess_a");
			await tick();
			const b = await s.startAttempt("sess_a");
			const first = await s.pay(b);
			await tick();
			// The paid cart was cleared; the shopper fills it again and starts C.
			await s.fillCart("sess_a");
			const c = await s.startAttempt("sess_a");
			await tick();
			const late = await s.pay(a);
			await tick();
			const next = await s.pay(c);

			expect(late.status).toBe("on-hold");
			expect(late.metadata?.duplicateOfOrderId).toBe(first.id);
			expect(next.status).toBe("processing");
			expect(next.metadata?.duplicateOfOrderId).toBeUndefined();
			expect(s.grantsFor(next.id)).toHaveLength(1);
		});

		it("holds one of two payments confirmed together", async () => {
			const s = shop(provider);
			if (provider === "mock") registerPaymentProvider(createMockPaymentProvider());
			// An earlier order from another cart makes the customer record, so
			// the two payments below don't race to create it.
			await s.fillCart("sess_z");
			await s.pay(await s.startAttempt("sess_z"));
			await s.fillCart("sess_a");
			const a = await s.startAttempt("sess_a");
			await tick();
			const b = await s.startAttempt("sess_a");
			await tick();
			const orders = await Promise.all([s.pay(a), s.pay(b)]);
			const statuses = orders.map((o) => o.status).sort();
			expect(statuses).toEqual(["on-hold", "processing"]);
			const [held, kept] = orders[0]?.status === "on-hold" ? orders : [orders[1], orders[0]];
			expect(held?.metadata?.duplicateOfOrderId).toBe(kept?.id);
		});

		it("leaves a later purchase from the same cart alone", async () => {
			const s = shop(provider);
			if (provider === "mock") registerPaymentProvider(createMockPaymentProvider());
			await s.fillCart("sess_a");
			const first = await s.pay(await s.startAttempt("sess_a"));
			await tick();
			// The paid cart was cleared; the shopper fills it again.
			await s.fillCart("sess_a");
			const again = await s.pay(await s.startAttempt("sess_a"));
			expect(first.status).toBe("processing");
			expect(again.status).toBe("processing");
			expect(again.metadata?.duplicateOfOrderId).toBeUndefined();
			expect(s.grantsFor(again.id)).toHaveLength(1);
			expect(s.kvStore.get("cart-paid:sess_a")).toMatchObject({ orderId: again.id });
		});

		it("leaves a single attempt unchanged", async () => {
			const s = shop(provider);
			if (provider === "mock") registerPaymentProvider(createMockPaymentProvider());
			await s.fillCart("sess_a");
			const order = await s.pay(await s.startAttempt("sess_a"));
			expect(order.status).toBe("processing");
			expect(order.metadata?.duplicateOfOrderId).toBeUndefined();
			expect(s.grantsFor(order.id)).toHaveLength(1);
		});

		it("doesn't compare different shoppers' carts", async () => {
			const s = shop(provider);
			if (provider === "mock") registerPaymentProvider(createMockPaymentProvider());
			await s.fillCart("sess_a");
			await s.fillCart("sess_b");
			const a = await s.startAttempt("sess_a");
			await tick();
			await s.pay(await s.startAttempt("sess_b"));
			await tick();
			expect((await s.pay(a)).status).toBe("processing");
		});
	});
}

describe("releasing a held order to Processing", () => {
	async function setStatus(ctx: PluginContext, id: string, status: string) {
		const res = await adminApiRoutes["admin/orders/status"].handler(
			{
				request: new Request(`http://test/admin/orders/status?id=${id}`, { method: "POST" }),
				input: { status },
			} as RouteContext,
			ctx,
		);
		expect(res.status).toBe(200);
	}

	it("issues a duplicate's download links once", async () => {
		const s = shop();
		await s.fillCart("sess_a");
		const a = await s.startAttempt("sess_a");
		await tick();
		await s.pay(await s.startAttempt("sess_a"));
		await tick();
		const late = await s.pay(a);
		expect(s.grantsFor(late.id)).toHaveLength(0);

		await setStatus(s.ctx, late.id, "processing");
		expect(s.grantsFor(late.id)).toHaveLength(1);
		// Held by hand and released again: no second set.
		await setStatus(s.ctx, late.id, "on-hold");
		await setStatus(s.ctx, late.id, "processing");
		expect(s.grantsFor(late.id)).toHaveLength(1);
	});

	it("issues the download links a payment mismatch withheld", async () => {
		const s = shop();
		await s.fillCart("sess_a");
		const order = await s.pay(await s.startAttempt("sess_a"), 49000);
		expect(order.status).toBe("on-hold");
		expect(order.metadata?.paymentAmountMismatch).toBe(true);
		expect(s.grantsFor(order.id)).toHaveLength(0);

		await setStatus(s.ctx, order.id, "processing");
		expect(s.grantsFor(order.id)).toHaveLength(1);
	});
});

describe("the checkout draft", () => {
	it("records when the attempt started, on the draft only", async () => {
		const s = shop();
		await s.fillCart("sess_a");
		const before = Date.now();
		const { draftId } = await s.startAttempt("sess_a");
		const draft = s.kvStore.get(`draft:${draftId}`) as { cart: CartState };
		expect(Date.parse(draft.cart.checkoutStartedAt ?? "")).toBeGreaterThanOrEqual(before);
		const stored = s.kvStore.get("cart:sess_a") as CartState;
		expect(stored.checkoutStartedAt).toBeUndefined();
	});

	it("without a start time (made before this change) is never flagged", async () => {
		const s = shop();
		await s.fillCart("sess_a");
		const a = await s.startAttempt("sess_a");
		const draft = s.kvStore.get(`draft:${a.draftId}`) as { cart: CartState };
		const { checkoutStartedAt: _started, ...oldCart } = draft.cart;
		await s.ctx.kv.set(`draft:${a.draftId}`, { ...draft, cart: oldCart });
		await tick();
		const first = await s.pay(await s.startAttempt("sess_a"));
		await tick();
		const late = await s.pay(a);
		expect(first.status).toBe("processing");
		expect(late.status).toBe("processing");
	});
});

describe("the admin order route", () => {
	async function detail(ctx: PluginContext, id: string) {
		const routeCtx = {
			...ctx,
			user: ADMIN_USER,
			request: new Request(`http://test/admin/orders/item?id=${id}`),
		} as unknown as RouteContext;
		const res = (await sandbox.routes["admin/orders/item"].handler(routeCtx, ctx)) as Response;
		return (await res.json()) as { duplicateOf?: { id: string; orderNumber: string } };
	}

	it("gives the first order's number for a duplicate, and nothing once it's gone", async () => {
		const s = shop();
		await s.fillCart("sess_a");
		const a = await s.startAttempt("sess_a");
		await tick();
		const first = await s.pay(await s.startAttempt("sess_a"));
		await tick();
		const late = await s.pay(a);

		expect((await detail(s.ctx, late.id)).duplicateOf).toEqual({
			id: first.id,
			orderNumber: first.orderNumber,
		});
		expect((await detail(s.ctx, first.id)).duplicateOf).toBeUndefined();

		s.getCol("orders").delete(first.id);
		expect((await detail(s.ctx, late.id)).duplicateOf).toBeUndefined();
	});
});

describe("the hold notice", () => {
	const held = (metadata: Record<string, unknown>): Pick<Order, "status" | "metadata"> => ({
		status: "on-hold",
		metadata,
	});
	const first = { id: "ord_1", orderNumber: "1042" };

	it("links to the first order", () => {
		expect(holdReasons(held({ duplicateOfOrderId: "ord_1" }), first)).toEqual([
			{ kind: "duplicate", firstOrder: first },
		]);
		const html = renderToStaticMarkup(
			<HoldReasonsNotice order={held({ duplicateOfOrderId: "ord_1" })} duplicateOf={first} />,
		);
		expect(html).toContain('Duplicate payment of order <a href="#/orders/ord_1">1042</a>:');
		expect(html).toContain("Refund this order in full and turn on Restock items to put the stock back.");
	});

	it('says "an earlier order", with no link, when the first order is gone', () => {
		expect(holdReasons(held({ duplicateOfOrderId: "ord_1" }))).toEqual([
			{ kind: "duplicate", firstOrder: null },
		]);
		const html = renderToStaticMarkup(
			<HoldReasonsNotice order={held({ duplicateOfOrderId: "ord_1" })} />,
		);
		expect(html).toContain("Duplicate payment of an earlier order:");
		expect(html).toContain("Refund this order in full and turn on Restock items");
		expect(html).not.toContain("<a ");
	});

	it("ignores a first order that isn't the one recorded", () => {
		expect(
			holdReasons(held({ duplicateOfOrderId: "ord_1" }), { id: "ord_9", orderNumber: "1050" }),
		).toEqual([{ kind: "duplicate", firstOrder: null }]);
	});

	it("gives one line per reason when there are others too", () => {
		const html = renderToStaticMarkup(
			<HoldReasonsNotice
				order={held({ duplicateOfOrderId: "ord_1", stockOversold: true })}
				duplicateOf={first}
			/>,
		);
		expect(html).toContain("Stock ran out before this payment arrived");
		expect(html).toContain("Duplicate payment of order");
		expect(html.match(/<p /g)).toHaveLength(2);
	});

	it("shows nothing once the order has left on-hold", () => {
		expect(
			holdReasons({ status: "processing", metadata: { duplicateOfOrderId: "ord_1" } }, first),
		).toEqual([]);
	});
});
