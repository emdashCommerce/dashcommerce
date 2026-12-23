/**
 * Pausing a Stripe subscription sets `pause_collection`, but Stripe keeps
 * its status "active". The stored row must say "paused", or the admin's
 * Resume button (shown for paused rows) never appears.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { Subscription } from "../src/types";
import { ADMIN_USER, deliverWebhook, makeRouteContext } from "./helpers/route-harness";

const whsec = "whsec_test_sub_paused";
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

function stripeSub(overrides: Record<string, unknown> = {}) {
	return {
		id: "sub_plan",
		object: "subscription",
		customer: "cus_plan",
		status: "active",
		current_period_start: PERIOD_START,
		current_period_end: PERIOD_END,
		cancel_at_period_end: false,
		pause_collection: null,
		metadata: { dashcommerceProductId: "prod_plan" },
		items: {
			data: [
				{
					id: "si_plan",
					quantity: 1,
					price: {
						id: "price_plan",
						currency: "usd",
						unit_amount: 1500,
						recurring: { interval: "month", interval_count: 1 },
					},
				},
			],
		},
		...overrides,
	};
}

const paused = { pause_collection: { behavior: "mark_uncollectible" } };

function stripeShop() {
	return makeRouteContext({
		"settings:paymentProvider": "stripe",
		"settings:stripeSecretKey": "sk_test_sub_paused",
		"settings:stripeWebhookSecret": whsec,
	});
}

async function sendSubscriptionEvent(ctx: PluginContext, id: string, object: unknown) {
	const payload = JSON.stringify({ id, type: "customer.subscription.updated", data: { object } });
	const res = await deliverWebhook(ctx, payload, {
		"stripe-signature": await stripeSignature(payload),
	});
	expect(res.status).toBe(200);
}

function storedStatus(getCol: (name: string) => Map<string, unknown>) {
	const rows = [...getCol("subscriptions").values()] as Subscription[];
	expect(rows).toHaveLength(1);
	return rows[0]?.status;
}

describe("a Stripe subscription with its collection paused", () => {
	it("is stored as paused while Stripe still says active", async () => {
		const { ctx, getCol } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_paused", stripeSub(paused));

		expect(storedStatus(getCol)).toBe("paused");
	});

	it("is stored as paused during a trial too", async () => {
		const { ctx, getCol } = stripeShop();
		await sendSubscriptionEvent(
			ctx,
			"evt_paused_trial",
			stripeSub({ status: "trialing", ...paused }),
		);

		expect(storedStatus(getCol)).toBe("paused");
	});

	it("goes back to active once collection resumes", async () => {
		const { ctx, getCol } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_pause", stripeSub(paused));
		expect(storedStatus(getCol)).toBe("paused");

		await sendSubscriptionEvent(ctx, "evt_resume", stripeSub());
		expect(storedStatus(getCol)).toBe("active");
	});

	it("keeps a payment problem visible rather than hiding it as paused", async () => {
		const { ctx, getCol } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_past_due", stripeSub({ status: "past_due", ...paused }));

		expect(storedStatus(getCol)).toBe("past_due");
	});
});

/**
 * A Stripe shop whose API pauses and resumes one subscription. Like Stripe,
 * it replays its first answer to a repeated idempotency key and changes
 * nothing.
 */
function stripeApiShop() {
	const stripe = { paused: false };
	const answers = new Map<string, unknown>();
	const shop = makeRouteContext(
		{
			"settings:paymentProvider": "stripe",
			"settings:stripeSecretKey": "sk_test_sub_paused",
			"settings:stripeWebhookSecret": whsec,
		},
		async (url, init) => {
			if (url.includes("/v1/subscriptions/sub_plan") && init?.method === "POST") {
				const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
				if (!answers.has(key)) {
					const body = new URLSearchParams(typeof init.body === "string" ? init.body : "");
					stripe.paused = body.get("pause_collection") !== "";
					answers.set(key, stripeSub(stripe.paused ? paused : {}));
				}
				return Response.json(answers.get(key));
			}
			throw new Error(`Unexpected request: ${init?.method} ${url}`);
		},
	);
	return { ...shop, stripe };
}

async function subscriptionAction(ctx: PluginContext, id: string, action: "pause" | "resume") {
	const routeCtx = {
		request: new Request(`http://test/admin/subscriptions/action?id=${id}&action=${action}`, {
			method: "POST",
		}),
		input: {},
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const handler = adminApiRoutes["admin/subscriptions/action"].handler as (
		r: RouteContext,
		c: PluginContext,
	) => Promise<unknown>;
	const res = (await handler(routeCtx, ctx)) as Response;
	expect(res.status).toBe(200);
}

describe("pausing from the admin", () => {
	it("stores the row as paused before Stripe's webhook arrives, and resume makes it active", async () => {
		const { ctx, getCol } = stripeApiShop();
		await sendSubscriptionEvent(ctx, "evt_created", stripeSub());
		const [id] = [...getCol("subscriptions").keys()] as string[];

		await subscriptionAction(ctx, id as string, "pause");
		// No webhook yet: the row already says paused, so Resume shows.
		expect(storedStatus(getCol)).toBe("paused");

		await subscriptionAction(ctx, id as string, "resume");
		expect(storedStatus(getCol)).toBe("active");
	});

	it("reaches Stripe again when the same action repeats: pause, resume, pause, resume", async () => {
		const { ctx, getCol, stripe } = stripeApiShop();
		await sendSubscriptionEvent(ctx, "evt_created", stripeSub());
		const [id] = [...getCol("subscriptions").keys()] as string[];

		for (const action of ["pause", "resume", "pause", "resume"] as const) {
			// `updatedAt` has millisecond precision; a person is slower than that.
			await Bun.sleep(2);
			await subscriptionAction(ctx, id as string, action);
			expect(stripe.paused).toBe(action === "pause");
			expect(storedStatus(getCol)).toBe(action === "pause" ? "paused" : "active");
		}
	});
});
