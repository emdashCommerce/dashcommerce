/**
 * Stripe Elements fixes the amount when the shopper presses Pay, as hosted
 * checkout does: the card form starts without a PaymentIntent, and
 * checkout/create-intent prices the cart at that moment. Pressing Pay
 * again must not lock the shopper out of the stock they already hold.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RouteContext } from "emdash";
import {
	type PayableCart,
	cartReadyForPayment,
	deferredElementsOptions,
} from "../src/astro/islands/CheckoutFormIsland";
import { deleteLock, lockKey, sweepExpiredLocks } from "../src/cart/lock";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import type { CartState } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

const kes = (amount: number) => ({ amount, currency: "KES" });

describe("the card form before Pay", () => {
	const cart: PayableCart = {
		customerEmail: "buyer@example.com",
		shippingAddress: { country: "KE" },
		total: kes(174615),
		currency: "KES",
	};

	it("waits for the contact step", () => {
		expect(cartReadyForPayment(cart)).toBe(true);
		expect(cartReadyForPayment({ ...cart, customerEmail: undefined })).toBe(false);
		expect(cartReadyForPayment({ ...cart, shippingAddress: undefined })).toBe(false);
		expect(cartReadyForPayment(null)).toBe(false);
	});

	it("starts Stripe Elements in payment mode with the cart's amount, no intent", () => {
		expect(deferredElementsOptions(cart)).toEqual({
			mode: "payment",
			amount: 174615,
			currency: "kes",
		});
	});
});

/**
 * A shop on Stripe Elements selling one stock-tracked item with exactly one
 * left. It's a download (a numbered print run), so checkout needs no
 * delivery option and the tests stay about the total and the hold.
 */
function shop(settings: Record<string, unknown> = {}) {
	let created = 0;
	const { ctx, kvStore } = makeRouteContext(
		{
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "embedded",
			"settings:stripeSecretKey": "sk_test_x",
			...settings,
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
	(ctx as unknown as { content: unknown }).content = {
		async get(collection: string, id: string) {
			if (collection !== "products" || id !== "prod_mug") return null;
			return {
				id: "prod_mug",
				status: "published",
				data: {
					title: "Enamel Mug",
					type: "simple",
					prices: { KES: { amount: 50000 } },
					manage_stock: true,
					is_virtual: true,
					stock_quantity: 1,
				},
			};
		},
	};

	async function addShopper(sessionId: string) {
		const address = {
			firstName: "A",
			lastName: "B",
			line1: "Ngong Road",
			city: "Nairobi",
			region: "",
			postalCode: "",
			country: "KE",
		};
		const cart = {
			sessionId,
			currency: "KES",
			customerEmail: "buyer@example.com",
			billingAddress: address,
			shippingAddress: address,
			items: [
				{
					lineId: "l1",
					productId: "prod_mug",
					quantity: 1,
					title: "Enamel Mug",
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
			createdAt: "2026-11-26T08:00:00.000Z",
			updatedAt: "2026-11-26T08:00:00.000Z",
		} as unknown as CartState;
		await ctx.kv.set(`cart:${sessionId}`, cart);
	}

	async function pay(
		sessionId: string,
		input: Record<string, unknown> = {},
		route: "checkout/create-intent" | "checkout/create-session" = "checkout/create-intent",
	) {
		const routeCtx = {
			...ctx,
			request: new Request(`http://test/${route}`, {
				method: "POST",
				headers: { Cookie: `dashcommerce_sid=${sessionId}` },
			}),
			input,
		} as unknown as RouteContext;
		const res = (await sandbox.routes[route].handler(routeCtx, ctx)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	const locksFor = (sessionId: string) =>
		[...kvStore.entries()]
			.filter(
				([key, value]) =>
					key.startsWith("lock:") && (value as { sessionId: string }).sessionId === sessionId,
			)
			.map(([, value]) => (value as { orderDraftId: string }).orderDraftId);

	return { ctx, kvStore, addShopper, pay, locksFor, intentsMade: () => created };
}

describe("checkout/create-intent", () => {
	it("lets a shopper press Pay again without their own hold blocking the last unit", async () => {
		const { addShopper, pay, locksFor } = shop();
		await addShopper("sess_a");
		const first = await pay("sess_a");
		expect(first.status).toBe(200);

		const second = await pay("sess_a");
		expect(second.status).toBe(200);
		// One hold per shopper: the second attempt replaced the first.
		expect(locksFor("sess_a")).toEqual([second.body.orderDraftId as string]);
	});

	it("still holds the last unit against other shoppers", async () => {
		const { addShopper, pay } = shop();
		await addShopper("sess_a");
		await addShopper("sess_b");
		expect((await pay("sess_a")).status).toBe(200);
		const other = await pay("sess_b");
		expect(other.status).toBe(409);
		expect(JSON.stringify(other.body)).toContain("only 0 available");
	});
});

afterEach(() => resetPaymentProviders());

describe("the total the customer saw", () => {
	it("is charged when it still stands", async () => {
		const { addShopper, pay } = shop();
		await addShopper("sess_a");
		const res = await pay("sess_a", { expectedTotal: kes(50000) });
		expect(res.status).toBe(200);
		expect(res.body.total).toEqual(kes(50000));
	});

	it("is refused when the cart now costs something else, with no intent and no hold", async () => {
		const { addShopper, pay, locksFor, intentsMade } = shop();
		await addShopper("sess_a");
		const res = await pay("sess_a", { expectedTotal: kes(45000) });
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("cart_totals_changed");
		expect((res.body.cart as CartState).total).toEqual(kes(50000));
		expect(locksFor("sess_a")).toEqual([]);
		expect(intentsMade()).toBe(0);
	});

	it("is refused when the currency differs, and compares codes in any case", async () => {
		const { addShopper, pay } = shop();
		await addShopper("sess_a");
		expect(
			(await pay("sess_a", { expectedTotal: { amount: 50000, currency: "USD" } })).status,
		).toBe(409);
		expect(
			(await pay("sess_a", { expectedTotal: { amount: 50000, currency: "kes" } })).status,
		).toBe(200);
	});

	it("must be an amount and a currency when it's sent", async () => {
		const { addShopper, pay, intentsMade } = shop();
		await addShopper("sess_a");
		for (const bad of [
			null,
			"50000",
			{ amount: "50000", currency: "KES" },
			{ amount: 500.5, currency: "KES" },
			{ amount: 50000 },
		]) {
			expect((await pay("sess_a", { expectedTotal: bad })).status).toBe(400);
		}
		expect(intentsMade()).toBe(0);
	});

	it("is optional: without it create-intent works as before", async () => {
		const { addShopper, pay, intentsMade } = shop();
		await addShopper("sess_a");
		const res = await pay("sess_a");
		expect(res.status).toBe(200);
		expect(intentsMade()).toBe(1);
	});
});

describe("holds across attempts", () => {
	it("holds the stock again after a decline released the hold, and forgets released holds", async () => {
		const { ctx, kvStore, addShopper, pay, locksFor } = shop();
		await addShopper("sess_a");
		const first = await pay("sess_a");
		const draft = first.body.orderDraftId as string;
		expect(kvStore.get("hold:sess_a")).toBe(draft);

		// A decline (payment_intent.payment_failed) releases the hold.
		await deleteLock(ctx, draft);
		expect(locksFor("sess_a")).toEqual([]);
		expect(kvStore.has("hold:sess_a")).toBe(false);

		const retry = await pay("sess_a");
		expect(retry.status).toBe(200);
		expect(locksFor("sess_a")).toEqual([retry.body.orderDraftId as string]);
	});

	it("forgets the hold when it expires and is swept", async () => {
		const { ctx, kvStore, addShopper, pay } = shop();
		await addShopper("sess_a");
		const draft = (await pay("sess_a")).body.orderDraftId as string;
		const lock = kvStore.get(lockKey(draft)) as { expiresAt: string };
		await ctx.kv.set(lockKey(draft), { ...lock, expiresAt: "2000-01-01T00:00:00.000Z" });
		expect(await sweepExpiredLocks(ctx)).toBe(1);
		expect(kvStore.has("hold:sess_a")).toBe(false);
	});

	it("lets a shopper press Pay again on hosted checkout too", async () => {
		registerPaymentProvider(createMockPaymentProvider());
		const { ctx, addShopper, pay, locksFor } = shop({
			"settings:paymentProvider": "mock",
			"settings:checkoutMode": "hosted",
			"settings:mockSecretKey": "k",
			"settings:mockWebhookSecret": "test-secret",
		});
		await addShopper("sess_a");
		const first = await pay("sess_a", {}, "checkout/create-session");
		expect(first.status).toBe(200);
		const second = await pay("sess_a", {}, "checkout/create-session");
		expect(second.status).toBe(200);
		expect(locksFor("sess_a")).toHaveLength(1);
	});
});

describe("the card form's Pay flow", () => {
	const src = readFileSync(
		fileURLToPath(new URL("../src/astro/islands/CheckoutFormIsland.tsx", import.meta.url)),
		"utf8",
	);

	it("makes no intent before Pay, and validates the card form first", () => {
		expect(src).not.toContain("options={{ clientSecret");
		const submit = src.indexOf("await elements.submit()");
		const create = src.indexOf("await createIntent(cart.total)");
		const confirm = src.indexOf("await stripe.confirmPayment(");
		expect(submit).toBeGreaterThan(-1);
		expect(create).toBeGreaterThan(submit);
		expect(confirm).toBeGreaterThan(create);
		expect(src).toContain("clientSecret: intent.clientSecret");
	});

	it("sends the total the shopper saw, and shows the new total when it changed", () => {
		expect(src).toContain("JSON.stringify({ expectedTotal: shown })");
		expect(src).toContain('body.code === "cart_totals_changed"');
		expect(src).toContain('t("checkout.totalChanged", text');
	});

	it("guards Pay against a double tap and a total of nothing", () => {
		expect(src).toContain("if (!stripe || !elements || busyRef.current) return;");
		expect(src).toContain("if (cart.total.amount <= 0) {");
	});

	it("follows the cart while the form is open", () => {
		expect(src).toContain('window.addEventListener("dashcommerce:cart-updated", onCartUpdated)');
		expect(src).toContain("options={deferredElementsOptions(cart)}");
	});

	it("uses the currency's own minor unit for the changed total", () => {
		expect(src).toContain("m.amount / minorUnitsFactor(m.currency)");
	});
});
