/**
 * Pressing Pay again stops the shopper's earlier checkout attempt at the
 * provider before starting a new one, so both can't be paid. Where the
 * earlier one may already be paid, the new attempt is refused; where the
 * provider can't be reached, the new attempt goes ahead.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RouteContext } from "emdash";
import { STOREFRONT_TEXT_DEFAULTS } from "../src/astro/storefront-text-registry";
import { attemptKey, clearAttempt, stopEarlierAttempt } from "../src/cart/attempt";
import {
	type CancelCheckoutInput,
	type CancelCheckoutResult,
	type PaymentProvider,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { CartState } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const kes = (amount: number) => ({ amount, currency: "KES" });
const EARLIER_MESSAGE =
	"Your earlier payment is still going through. Check your email for a receipt before paying again.";

interface StripeCall {
	method: string;
	path: string;
	idempotencyKey: string | null;
}

/**
 * Stripe's PaymentIntents and Checkout Sessions, kept in memory. Cancel and
 * expire refuse as Stripe does once the payment is under way or done.
 */
function fakeStripe() {
	const intents = new Map<string, { id: string; status: string }>();
	const sessions = new Map<string, { id: string; status: string; payment_status: string }>();
	const calls: StripeCall[] = [];
	let down = false;
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json" },
		});
	const refuse = (message: string) =>
		json({ error: { type: "invalid_request_error", message } }, 400);

	async function fetch(url: string, init?: RequestInit): Promise<Response> {
		const method = init?.method ?? "GET";
		const path = new URL(url).pathname;
		const idempotencyKey = new Headers(init?.headers).get("Idempotency-Key");
		calls.push({ method, path, idempotencyKey });
		const stop = /^\/v1\/(payment_intents|checkout\/sessions)\/([^/]+)\/(cancel|expire)$/.exec(
			path,
		);
		if (stop && down) return json({ error: { message: "Stripe is down" } }, 500);
		if (path === "/v1/payment_intents" && method === "POST") {
			const params = new URLSearchParams(String(init?.body ?? ""));
			const id = `pi_${intents.size + 1}`;
			intents.set(id, { id, status: "requires_payment_method" });
			return json({
				id,
				client_secret: `${id}_secret`,
				amount: Number(params.get("amount")),
				currency: params.get("currency"),
				status: "requires_payment_method",
			});
		}
		if (path === "/v1/checkout/sessions" && method === "POST") {
			const id = `cs_${sessions.size + 1}`;
			sessions.set(id, { id, status: "open", payment_status: "unpaid" });
			return json({
				id,
				object: "checkout.session",
				url: `https://checkout.stripe.com/c/pay/${id}`,
			});
		}
		if (stop?.[1] === "payment_intents") {
			const pi = intents.get(stop[2] ?? "");
			if (!pi) return json({ error: { message: "No such payment_intent" } }, 404);
			if (["processing", "succeeded", "canceled"].includes(pi.status)) {
				return refuse(
					`You cannot cancel this PaymentIntent because it has a status of ${pi.status}.`,
				);
			}
			pi.status = "canceled";
			return json(pi);
		}
		if (stop?.[1] === "checkout/sessions") {
			const session = sessions.get(stop[2] ?? "");
			if (!session) return json({ error: { message: "No such checkout.session" } }, 404);
			if (session.status !== "open")
				return refuse("Only Checkout Sessions with a status of open can be expired.");
			session.status = "expired";
			return json(session);
		}
		const read = /^\/v1\/(payment_intents|checkout\/sessions)\/([^/]+)$/.exec(path);
		if (read && method === "GET") {
			const found =
				read[1] === "payment_intents" ? intents.get(read[2] ?? "") : sessions.get(read[2] ?? "");
			return found ? json(found) : json({ error: { message: "Not found" } }, 404);
		}
		throw new Error(`Unexpected request: ${method} ${url}`);
	}

	return {
		fetch,
		calls,
		intents,
		sessions,
		setDown(value: boolean) {
			down = value;
		},
		/** The cancel and expire calls made. */
		stops: () => calls.filter((c) => /\/(cancel|expire)$/.test(c.path)),
	};
}

/** A shop selling one download, with stock tracked and plenty left. */
function shop(settings: Record<string, unknown>) {
	const stripe = fakeStripe();
	const warnings: string[] = [];
	const { ctx, kvStore } = makeRouteContext(settings, stripe.fetch);
	const log = ctx.log;
	(ctx as unknown as { log: typeof log }).log = {
		...log,
		warn(message: string) {
			warnings.push(message);
		},
	};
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

	async function pressPay(
		sessionId: string,
		route: "checkout/create-intent" | "checkout/create-session",
	) {
		const routeCtx = {
			...ctx,
			request: new Request(`http://test/${route}`, {
				method: "POST",
				headers: { Cookie: `dashcommerce_sid=${sessionId}` },
			}),
			input: {},
		} as unknown as RouteContext;
		const res = (await sandbox.routes[route].handler(routeCtx, ctx)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	const keys = (prefix: string) => [...kvStore.keys()].filter((k) => k.startsWith(prefix));

	return { ctx, kvStore, stripe, warnings, fillCart, pressPay, keys };
}

describe("Stripe card form (create-intent)", () => {
	const cardShop = () =>
		shop({
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "embedded",
			"settings:stripeSecretKey": "sk_test_x",
		});
	const pay = (s: ReturnType<typeof shop>) => s.pressPay("sess_a", "checkout/create-intent");

	it("records the attempt and stops nothing on the first Pay", async () => {
		const s = cardShop();
		await s.fillCart("sess_a");
		const first = await pay(s);
		expect(first.status).toBe(200);
		expect(s.stripe.stops()).toEqual([]);
		expect(s.kvStore.get(attemptKey("sess_a"))).toMatchObject({
			orderDraftId: first.body.orderDraftId,
			providerId: "stripe",
			kind: "intent",
			reference: "pi_1",
		});
	});

	it("cancels the earlier PaymentIntent before making the next, with no idempotency key", async () => {
		const s = cardShop();
		await s.fillCart("sess_a");
		await pay(s);
		const second = await pay(s);
		expect(second.status).toBe(200);
		expect(second.body.paymentIntentId).toBe("pi_2");
		expect(s.stripe.intents.get("pi_1")?.status).toBe("canceled");
		expect(s.stripe.stops()).toEqual([
			{ method: "POST", path: "/v1/payment_intents/pi_1/cancel", idempotencyKey: null },
		]);
		// The cancel came before the new intent.
		const paths = s.stripe.calls.map((c) => c.path);
		expect(paths.indexOf("/v1/payment_intents/pi_1/cancel")).toBeLessThan(
			paths.lastIndexOf("/v1/payment_intents"),
		);
		expect(s.kvStore.get(attemptKey("sess_a"))).toMatchObject({ reference: "pi_2" });
	});

	it("goes ahead when the earlier one was already cancelled", async () => {
		const s = cardShop();
		await s.fillCart("sess_a");
		await pay(s);
		const pi = s.stripe.intents.get("pi_1");
		if (pi) pi.status = "canceled";
		expect((await pay(s)).status).toBe(200);
	});

	for (const status of ["processing", "succeeded"]) {
		it(`refuses with 409 when the earlier one is ${status}: no new intent, draft or hold`, async () => {
			const s = cardShop();
			await s.fillCart("sess_a");
			const first = await pay(s);
			const pi = s.stripe.intents.get("pi_1");
			if (pi) pi.status = status;
			const drafts = s.keys("draft:");
			const locks = s.keys("lock:");

			const second = await pay(s);
			expect(second.status).toBe(409);
			expect(second.body).toEqual({ error: EARLIER_MESSAGE, code: "earlier_payment_processing" });
			expect(s.stripe.intents.size).toBe(1);
			expect(s.keys("draft:")).toEqual(drafts);
			expect(s.keys("lock:")).toEqual(locks);
			expect(s.kvStore.get("hold:sess_a")).toBe(first.body.orderDraftId);
			expect(s.kvStore.get(attemptKey("sess_a"))).toMatchObject({ reference: "pi_1" });
		});
	}

	it("starts the new attempt and logs a warning when Stripe can't be reached", async () => {
		const s = cardShop();
		await s.fillCart("sess_a");
		await pay(s);
		s.stripe.setDown(true);
		const second = await pay(s);
		expect(second.status).toBe(200);
		expect(second.body.paymentIntentId).toBe("pi_2");
		expect(s.warnings).toContain(
			"Could not stop the earlier checkout attempt; starting the new one anyway",
		);
	});

	it("leaves other shoppers' attempts alone", async () => {
		const s = cardShop();
		await s.fillCart("sess_a");
		await s.fillCart("sess_b");
		await pay(s);
		expect((await s.pressPay("sess_b", "checkout/create-intent")).status).toBe(200);
		expect(s.stripe.stops()).toEqual([]);
	});
});

describe("Stripe hosted checkout (create-session)", () => {
	const hostedShop = () =>
		shop({
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "hosted",
			"settings:stripeSecretKey": "sk_test_x",
			"settings:stripeWebhookSecret": "whsec_x",
		});
	const pay = (s: ReturnType<typeof shop>) => s.pressPay("sess_a", "checkout/create-session");

	it("records the session and its page", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		const first = await pay(s);
		expect(first.status).toBe(200);
		expect(s.kvStore.get(attemptKey("sess_a"))).toMatchObject({
			orderDraftId: first.body.orderDraftId,
			providerId: "stripe",
			kind: "checkout",
			reference: "cs_1",
			checkoutUrl: "https://checkout.stripe.com/c/pay/cs_1",
		});
	});

	it("expires the earlier Checkout Session before making the next", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		await pay(s);
		const second = await pay(s);
		expect(second.status).toBe(200);
		expect(second.body.sessionId).toBe("cs_2");
		expect(s.stripe.sessions.get("cs_1")?.status).toBe("expired");
		expect(s.stripe.stops()).toEqual([
			{ method: "POST", path: "/v1/checkout/sessions/cs_1/expire", idempotencyKey: null },
		]);
	});

	it("refuses with 409 when the earlier session is complete and paid", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		await pay(s);
		const session = s.stripe.sessions.get("cs_1");
		if (session) Object.assign(session, { status: "complete", payment_status: "paid" });
		const second = await pay(s);
		expect(second.status).toBe(409);
		expect(second.body.code).toBe("earlier_payment_processing");
		expect(s.stripe.sessions.size).toBe(1);
	});

	it("refuses when the earlier session is complete but its payment is still on the way", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		await pay(s);
		const session = s.stripe.sessions.get("cs_1");
		if (session) Object.assign(session, { status: "complete", payment_status: "unpaid" });
		expect((await pay(s)).status).toBe(409);
	});

	it("starts the new session when Stripe can't be reached", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		await pay(s);
		s.stripe.setDown(true);
		const second = await pay(s);
		expect(second.status).toBe(200);
		expect(second.body.sessionId).toBe("cs_2");
		expect(s.warnings).toHaveLength(1);
	});

	it("cancels an earlier card-form intent too, by the record's kind", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		await s.ctx.kv.set(attemptKey("sess_a"), {
			orderDraftId: "draft_card",
			providerId: "stripe",
			kind: "intent",
			reference: "pi_9",
			startedAt: "2026-12-19T08:00:00.000Z",
		});
		s.stripe.intents.set("pi_9", { id: "pi_9", status: "requires_payment_method" });
		expect((await pay(s)).status).toBe(200);
		expect(s.stripe.intents.get("pi_9")?.status).toBe("canceled");
	});
});

describe("other providers' hosted checkout", () => {
	/** A hosted provider whose cancelCheckout answers `answer`. */
	function withCancel(
		answer: CancelCheckoutResult | Error,
		seen: CancelCheckoutInput[],
	): PaymentProvider {
		return {
			...createMockPaymentProvider({ id: "mock" }),
			async cancelCheckout(_ctx, input, credentials) {
				expect(credentials.secretKey).toBe("k");
				seen.push(input);
				if (answer instanceof Error) throw answer;
				return answer;
			},
		};
	}
	const mockShop = () =>
		shop({
			"settings:paymentProvider": "mock",
			"settings:checkoutMode": "hosted",
			"settings:mockSecretKey": "k",
			"settings:mockWebhookSecret": "test-secret",
		});
	const pay = (s: ReturnType<typeof shop>) => s.pressPay("sess_a", "checkout/create-session");

	it("passes the stored reference and page to cancelCheckout", async () => {
		const seen: CancelCheckoutInput[] = [];
		registerPaymentProvider(withCancel({ status: "cancelled" }, seen), { override: true });
		const s = mockShop();
		await s.fillCart("sess_a");
		const first = await pay(s);
		expect((await pay(s)).status).toBe(200);
		const draft = first.body.orderDraftId as string;
		expect(seen).toEqual([
			{
				checkoutReference: `mock_ref_${draft}`,
				checkoutUrl: `https://shop.example/thank-you/${draft}?session_id=%7BCHECKOUT_SESSION_ID%7D&mock=1`,
				orderDraftId: draft,
			},
		]);
	});

	it("refuses when the provider says the earlier one is processing", async () => {
		registerPaymentProvider(withCancel({ status: "processing" }, []), { override: true });
		const s = mockShop();
		await s.fillCart("sess_a");
		await pay(s);
		const second = await pay(s);
		expect(second.status).toBe(409);
		expect(second.body.error).toBe(EARLIER_MESSAGE);
	});

	it("goes ahead with a warning when the provider throws", async () => {
		registerPaymentProvider(withCancel(new Error("provider down"), []), { override: true });
		const s = mockShop();
		await s.fillCart("sess_a");
		await pay(s);
		expect((await pay(s)).status).toBe(200);
		expect(s.warnings).toHaveLength(1);
	});

	it("goes ahead with a warning when the provider answers an unknown status", async () => {
		registerPaymentProvider(withCancel({ status: "gone" } as unknown as CancelCheckoutResult, []), {
			override: true,
		});
		const s = mockShop();
		await s.fillCart("sess_a");
		await pay(s);
		expect((await pay(s)).status).toBe(200);
		expect(s.warnings).toHaveLength(1);
	});

	it("reads no credentials for a provider without cancelCheckout", async () => {
		registerPaymentProvider(createMockPaymentProvider({ id: "mock" }), { override: true });
		const { ctx } = makeRouteContext({ "settings:mockSecretKey": "k" });
		await ctx.kv.set(attemptKey("sess_a"), {
			orderDraftId: "draft_a",
			providerId: "mock",
			kind: "checkout",
			reference: "mock_ref_draft_a",
			startedAt: "2026-12-19T08:00:00.000Z",
		});
		const read: string[] = [];
		const get = ctx.kv.get.bind(ctx.kv);
		(ctx.kv as { get: typeof get }).get = (async (key: string) => {
			read.push(key);
			return get(key);
		}) as typeof get;
		expect(await stopEarlierAttempt(ctx, "sess_a")).toBe(true);
		expect(read).toEqual([attemptKey("sess_a")]);
	});

	it("calls nothing for a provider without cancelCheckout (Paystack)", async () => {
		registerPaymentProvider(createMockPaymentProvider({ id: "mock" }), { override: true });
		const s = mockShop();
		await s.fillCart("sess_a");
		await pay(s);
		expect((await pay(s)).status).toBe(200);
		expect(s.warnings).toEqual([]);
		expect(s.stripe.calls).toEqual([]);
	});
});

describe("a cart that became free", () => {
	/** The hosted Stripe shop, with the print given away. */
	async function freeShop() {
		const s = shop({
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "hosted",
			"settings:stripeSecretKey": "sk_test_x",
			"settings:stripeWebhookSecret": "whsec_x",
		});
		type Product = { data: { prices: unknown } } | null;
		type Get = (collection: string, id: string) => Promise<Product>;
		const content = (s.ctx as unknown as { content: { get: Get } }).content;
		const get = content.get;
		content.get = async (collection: string, id: string) => {
			const product = await get(collection, id);
			if (product) product.data.prices = { KES: { amount: 0 } };
			return product;
		};
		await s.fillCart("sess_a");
		const cart = (await s.ctx.kv.get("cart:sess_a")) as CartState;
		const zero = kes(0);
		await s.ctx.kv.set("cart:sess_a", {
			...cart,
			items: cart.items.map((line) => ({ ...line, unitPrice: zero, lineSubtotal: zero })),
			subtotal: zero,
			total: zero,
		});
		// An earlier paid attempt for this cart, made before it became free.
		await s.ctx.kv.set(attemptKey("sess_a"), {
			orderDraftId: "draft_paid",
			providerId: "stripe",
			kind: "intent",
			reference: "pi_9",
			startedAt: "2026-12-19T08:00:00.000Z",
		});
		return s;
	}
	const pay = (s: ReturnType<typeof shop>) => s.pressPay("sess_a", "checkout/create-session");

	it("stops the earlier paid attempt before placing the free order", async () => {
		const s = await freeShop();
		s.stripe.intents.set("pi_9", { id: "pi_9", status: "requires_payment_method" });
		const res = await pay(s);
		expect(res.status).toBe(200);
		expect(res.body.free).toBe(true);
		expect(s.stripe.intents.get("pi_9")?.status).toBe("canceled");
		expect(s.stripe.stops()).toEqual([
			{ method: "POST", path: "/v1/payment_intents/pi_9/cancel", idempotencyKey: null },
		]);
	});

	it("refuses the free order when the earlier attempt is still processing", async () => {
		const s = await freeShop();
		s.stripe.intents.set("pi_9", { id: "pi_9", status: "processing" });
		const second = await pay(s);
		expect(second.status).toBe(409);
		expect(second.body.code).toBe("earlier_payment_processing");
		// No free order: the cart is still there and the record kept.
		expect(s.kvStore.has("cart:sess_a")).toBe(true);
		expect(s.kvStore.get(attemptKey("sess_a"))).toMatchObject({ reference: "pi_9" });
	});
});

const whsec = "whsec_test_stop_earlier";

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

describe("clearing the record when an order is made", () => {
	it("forgets a paid attempt, so the shopper's next purchase stops nothing", async () => {
		const s = shop({
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "embedded",
			"settings:stripeSecretKey": "sk_test_x",
			"settings:stripeWebhookSecret": whsec,
		});
		await s.fillCart("sess_a");
		const first = await s.pressPay("sess_a", "checkout/create-intent");
		const payload = JSON.stringify({
			id: "evt_pi_1",
			type: "payment_intent.succeeded",
			data: {
				object: {
					id: "pi_1",
					amount: 50000,
					amount_received: 50000,
					currency: "kes",
					status: "succeeded",
					metadata: { orderDraftId: first.body.orderDraftId, sessionId: "sess_a" },
				},
			},
		});
		const res = await deliverWebhook(s.ctx, payload, {
			"stripe-signature": await stripeSignature(payload),
		});
		expect(res.status).toBe(200);
		expect(s.kvStore.has(attemptKey("sess_a"))).toBe(false);

		await s.fillCart("sess_a");
		expect((await s.pressPay("sess_a", "checkout/create-intent")).status).toBe(200);
		expect(s.stripe.stops()).toEqual([]);
	});

	const hostedShop = () =>
		shop({
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "hosted",
			"settings:stripeSecretKey": "sk_test_x",
			"settings:stripeWebhookSecret": whsec,
		});
	const payHosted = (s: ReturnType<typeof shop>) => s.pressPay("sess_a", "checkout/create-session");

	/** Stripe's webhook for a Checkout Session that is complete but unpaid. */
	async function sendSessionEvent(
		s: ReturnType<typeof shop>,
		type: string,
		id: string,
		orderDraftId: unknown,
		mode = "payment",
	) {
		const payload = JSON.stringify({
			id: `evt_${type}_${id}`,
			type,
			data: {
				object: {
					id,
					object: "checkout.session",
					mode,
					status: "complete",
					payment_status: "unpaid",
					...(mode === "subscription" ? { subscription: "sub_1" } : {}),
					metadata: { orderDraftId },
				},
			},
		});
		const res = await deliverWebhook(s.ctx, payload, {
			"stripe-signature": await stripeSignature(payload),
		});
		expect(res.status).toBe(200);
	}

	it("lets the shopper pay again once a bank debit has failed, but not while it is on its way", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		const first = await payHosted(s);
		const session = s.stripe.sessions.get("cs_1");
		if (session) Object.assign(session, { status: "complete", payment_status: "unpaid" });
		const draft = first.body.orderDraftId;

		await sendSessionEvent(s, "checkout.session.completed", "cs_1", draft);
		expect((await payHosted(s)).status).toBe(409);

		await sendSessionEvent(s, "checkout.session.async_payment_failed", "cs_1", draft);
		expect(s.kvStore.has(attemptKey("sess_a"))).toBe(false);
		const again = await payHosted(s);
		expect(again.status).toBe(200);
		expect(again.body.sessionId).toBe("cs_2");
	});

	it("keeps the later attempt when an earlier session's end arrives late", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		const first = await payHosted(s);
		await payHosted(s);
		await sendSessionEvent(s, "checkout.session.expired", "cs_1", first.body.orderDraftId);
		expect(s.kvStore.get(attemptKey("sess_a"))).toMatchObject({ reference: "cs_2" });
	});

	it("forgets a subscription checkout whose first payment is still on its way", async () => {
		const s = hostedShop();
		await s.fillCart("sess_a");
		const first = await payHosted(s);
		const session = s.stripe.sessions.get("cs_1");
		if (session) Object.assign(session, { status: "complete", payment_status: "unpaid" });
		const draft = first.body.orderDraftId;
		await sendSessionEvent(s, "checkout.session.completed", "cs_1", draft, "subscription");
		expect(s.kvStore.has(attemptKey("sess_a"))).toBe(false);

		// The webhook emptied that cart; the next one is a new purchase.
		await s.fillCart("sess_a");
		expect((await payHosted(s)).status).toBe(200);
	});

	it("deletes the attempt its order came from, and keeps a later one", async () => {
		const { ctx, kvStore } = makeRouteContext({});
		const record = (orderDraftId: string) => ({
			orderDraftId,
			providerId: "stripe",
			kind: "intent",
			reference: "pi_1",
			startedAt: "2026-12-19T08:00:00.000Z",
		});
		await ctx.kv.set(attemptKey("sess_a"), record("draft_b"));
		await clearAttempt(ctx, "sess_a", "draft_a");
		expect(kvStore.get(attemptKey("sess_a"))).toMatchObject({ orderDraftId: "draft_b" });
		await clearAttempt(ctx, "sess_a", "draft_b");
		expect(kvStore.has(attemptKey("sess_a"))).toBe(false);
	});
});

describe("what the shopper sees", () => {
	const source = (path: string) =>
		readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

	it("has a storefront text the shop can change, matching the route's message", () => {
		expect(STOREFRONT_TEXT_DEFAULTS["checkout.earlierPaymentProcessing"]).toBe(EARLIER_MESSAGE);
	});

	it("the card form shows it for the 409", () => {
		const src = source("../src/astro/islands/CheckoutFormIsland.tsx");
		expect(src).toContain('body.code === "earlier_payment_processing"');
		expect(src).toContain('setError(t("checkout.earlierPaymentProcessing", text))');
	});

	it("the hosted form shows it for the 409 and enables Pay again", () => {
		const src = source("../src/astro/components/HostedCheckoutForm.astro");
		expect(src).toContain('earlierPaymentProcessing: t("checkout.earlierPaymentProcessing", text)');
		expect(src).toContain('failed.code === "earlier_payment_processing"');
		// The thrown message lands in the catch that resets the Pay button.
		const check = src.indexOf('failed.code === "earlier_payment_processing"');
		const reset = src.indexOf("resetPayButton();", check);
		expect(reset).toBeGreaterThan(check);
	});
});
