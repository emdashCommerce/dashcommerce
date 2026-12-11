/**
 * Pausing a Stripe subscription sets `pause_collection`, but Stripe keeps
 * its status "active". The stored row must say "paused", or the admin's
 * Resume button (shown for paused rows) never appears.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import type { Subscription } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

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
