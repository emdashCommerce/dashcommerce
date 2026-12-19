/**
 * Keeping a subscription that is set to cancel at the end of its period.
 *
 * - Stripe can always undo it; the local row follows Stripe's webhook.
 * - Another provider can only if it implements `keepSubscription`.
 * - Cancel, keep and cancel again each reach Stripe: a reused idempotency
 *   key would make Stripe replay its first reply instead.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { Subscription } from "../src/types";
import { ADMIN_USER, deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const whsec = "whsec_test_keep";
const PERIOD_START = 1_764_547_200; // 1 Dec 2025
const PERIOD_END = 1_767_225_600; // 1 Jan 2026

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

function stripeSub(cancelAtPeriodEnd: boolean) {
	return {
		id: "sub_keep",
		object: "subscription",
		customer: "cus_keep",
		status: "active",
		cancel_at_period_end: cancelAtPeriodEnd,
		pause_collection: null,
		metadata: { dashcommerceProductId: "prod_plan" },
		items: {
			data: [
				{
					id: "si_keep",
					quantity: 1,
					current_period_start: PERIOD_START,
					current_period_end: PERIOD_END,
					price: {
						id: "price_keep",
						currency: "kes",
						unit_amount: 50000,
						recurring: { interval: "month", interval_count: 1 },
					},
				},
			],
		},
	};
}

interface StripeCall {
	body: URLSearchParams;
	idempotencyKey: string | null;
}

/** A Stripe shop whose API echoes the requested cancel_at_period_end. */
function stripeShop() {
	const calls: StripeCall[] = [];
	const h = makeRouteContext(
		{
			"settings:paymentProvider": "stripe",
			"settings:stripeSecretKey": "sk_test_keep",
			"settings:stripeWebhookSecret": whsec,
			"settings:storeCurrency": "KES",
			"settings:currencies": ["KES"],
		},
		async (url, init) => {
			if (url.includes("/v1/subscriptions/sub_keep") && init?.method === "POST") {
				const body = new URLSearchParams(typeof init.body === "string" ? init.body : "");
				calls.push({
					body,
					idempotencyKey: new Headers(init.headers).get("Idempotency-Key"),
				});
				return Response.json(stripeSub(body.get("cancel_at_period_end") === "true"));
			}
			throw new Error(`Unexpected request: ${init?.method} ${url}`);
		},
	);
	return { ...h, calls };
}

async function sendSubscriptionEvent(ctx: PluginContext, id: string, cancelAtPeriodEnd: boolean) {
	const payload = JSON.stringify({
		id,
		type: "customer.subscription.updated",
		data: { object: stripeSub(cancelAtPeriodEnd) },
	});
	const res = await deliverWebhook(ctx, payload, {
		"stripe-signature": await stripeSignature(payload),
	});
	expect(res.status).toBe(200);
	// Let the row's updatedAt move on before the next action.
	await new Promise((r) => setTimeout(r, 2));
}

function storedSub(getCol: (name: string) => Map<string, Record<string, unknown>>) {
	const rows = [...getCol("subscriptions").entries()];
	expect(rows).toHaveLength(1);
	const [id, data] = rows[0] as [string, Record<string, unknown>];
	return { ...(data as unknown as Subscription), id };
}

async function adminCall(
	ctx: PluginContext,
	route: "admin/subscriptions/action" | "admin/subscriptions",
	query: string,
	input?: Record<string, unknown>,
) {
	const routeCtx = {
		request: new Request(`http://test/${route}${query}`, {
			method: route === "admin/subscriptions" ? "GET" : "POST",
		}),
		input,
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const handler = adminApiRoutes[route].handler as (
		r: RouteContext,
		c: PluginContext,
	) => Promise<unknown>;
	const res = (await handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function providerSub(cancelAtPeriodEnd: boolean): Subscription {
	const now = new Date().toISOString();
	return {
		id: "sub_local",
		stripeSubscriptionId: "acme:plan_1",
		providerId: "acme",
		providerSubscriptionId: "plan_1",
		customerId: "cust_1",
		productId: "prod_plan",
		status: "active",
		currency: "KES",
		unitAmount: { amount: 50000, currency: "KES" },
		quantity: 1,
		interval: "month",
		intervalCount: 1,
		currentPeriodStart: now,
		currentPeriodEnd: now,
		cancelAtPeriodEnd,
		createdAt: now,
		updatedAt: now,
	};
}

describe("keeping a Stripe subscription that cancels at period end", () => {
	it("is offered, and unsets cancel_at_period_end at Stripe", async () => {
		const { ctx, getCol, calls } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_cancelling", true);
		const { id } = storedSub(getCol);

		const list = await adminCall(ctx, "admin/subscriptions", "");
		expect((list.body.items as Array<{ canKeep?: boolean }>)[0]?.canKeep).toBe(true);

		const res = await adminCall(ctx, "admin/subscriptions/action", `?id=${id}&action=keep`, {});
		expect(res.status).toBe(200);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.body.get("cancel_at_period_end")).toBe("false");

		// The row follows Stripe's webhook, as it does for a cancel.
		await sendSubscriptionEvent(ctx, "evt_kept", false);
		expect(storedSub(getCol).cancelAtPeriodEnd).toBe(false);
	});

	it("sends a new request each time it is cancelled, kept and cancelled again", async () => {
		const { ctx, getCol, calls } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_created", false);
		const { id } = storedSub(getCol);
		const cancelAtEnd = () =>
			adminCall(ctx, "admin/subscriptions/action", `?id=${id}&action=cancel`, {
				mode: "at_period_end",
			});

		expect((await cancelAtEnd()).status).toBe(200);
		await sendSubscriptionEvent(ctx, "evt_cancelling", true);
		const kept = await adminCall(ctx, "admin/subscriptions/action", `?id=${id}&action=keep`, {});
		expect(kept.status).toBe(200);
		await sendSubscriptionEvent(ctx, "evt_kept", false);
		expect((await cancelAtEnd()).status).toBe(200);

		expect(calls.map((c) => c.body.get("cancel_at_period_end"))).toEqual(["true", "false", "true"]);
		const keys = calls.map((c) => c.idempotencyKey);
		expect(keys.every((k) => typeof k === "string" && k.length > 0)).toBe(true);
		expect(new Set(keys).size).toBe(3);
	});

	it("reuses the key when keep is sent twice with nothing changed in between", async () => {
		const { ctx, getCol, calls } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_cancelling", true);
		const { id } = storedSub(getCol);
		const keep = () => adminCall(ctx, "admin/subscriptions/action", `?id=${id}&action=keep`, {});

		expect((await keep()).status).toBe(200);
		expect((await keep()).status).toBe(200);
		expect(calls).toHaveLength(2);
		expect(calls[0]?.idempotencyKey).toBe(calls[1]?.idempotencyKey);
	});

	it("is refused for a subscription that isn't set to cancel", async () => {
		const { ctx, getCol, calls } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_active", false);
		const { id } = storedSub(getCol);

		const res = await adminCall(ctx, "admin/subscriptions/action", `?id=${id}&action=keep`, {});
		expect(res.status).toBe(409);
		expect(res.body.error).toBe("This subscription isn't set to cancel at the end of its period.");
		expect(calls).toHaveLength(0);
	});
});

describe("keeping a subscription that has ended", () => {
	it("is refused before the provider is called", async () => {
		const kept: string[] = [];
		registerPaymentProvider({
			...createMockPaymentProvider({ id: "acme" }),
			async keepSubscription(_ctx, input) {
				kept.push(input.providerSubscriptionId);
				return { providerSubscriptionId: input.providerSubscriptionId, status: "active" };
			},
		});
		const { ctx, getCol } = makeRouteContext({ "settings:acmeSecretKey": "test-key" });
		await ctx.storage.subscriptions.put("sub_local", { ...providerSub(true), status: "canceled" });

		const res = await adminCall(ctx, "admin/subscriptions/action", "?id=sub_local&action=keep", {});
		expect(res.status).toBe(409);
		expect(kept).toEqual([]);
		expect(storedSub(getCol).status).toBe("canceled");
	});
});

describe("keeping another provider's subscription", () => {
	it("is not offered, and is refused, when the provider can't do it", async () => {
		registerPaymentProvider(createMockPaymentProvider({ id: "acme" }));
		const { ctx, getCol } = makeRouteContext({ "settings:acmeSecretKey": "test-key" });
		await ctx.storage.subscriptions.put("sub_local", providerSub(true));

		const list = await adminCall(ctx, "admin/subscriptions", "");
		expect((list.body.items as Array<{ canKeep?: boolean }>)[0]?.canKeep).toBe(false);

		const res = await adminCall(ctx, "admin/subscriptions/action", "?id=sub_local&action=keep", {});
		expect(res.status).toBe(409);
		expect(res.body.error).toBe("Mock (acme) can't undo a cancellation.");
		expect(storedSub(getCol).cancelAtPeriodEnd).toBe(true);
	});

	it("calls keepSubscription and saves the reply when the provider has it", async () => {
		const kept: string[] = [];
		registerPaymentProvider({
			...createMockPaymentProvider({ id: "acme" }),
			async keepSubscription(_ctx, input) {
				kept.push(input.providerSubscriptionId);
				return { providerSubscriptionId: input.providerSubscriptionId, status: "active" };
			},
		});
		const { ctx, getCol } = makeRouteContext({ "settings:acmeSecretKey": "test-key" });
		await ctx.storage.subscriptions.put("sub_local", providerSub(true));

		const list = await adminCall(ctx, "admin/subscriptions", "");
		expect((list.body.items as Array<{ canKeep?: boolean }>)[0]?.canKeep).toBe(true);

		const res = await adminCall(ctx, "admin/subscriptions/action", "?id=sub_local&action=keep", {});
		expect(res.status).toBe(200);
		expect(kept).toEqual(["plan_1"]);
		expect(storedSub(getCol).cancelAtPeriodEnd).toBe(false);
	});
});
