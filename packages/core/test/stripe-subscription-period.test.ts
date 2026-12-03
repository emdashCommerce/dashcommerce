/**
 * Stripe API versions from 2025-03-31 send a subscription's billing period
 * on its items, not on the subscription. The stored period must come from
 * there, or the admin shows the period ending today and the cancel dialog
 * the wrong end date.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import type { Subscription } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

const whsec = "whsec_test_sub_period";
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

type Item = Record<string, unknown>;

function item(overrides: Item = {}): Item {
	return {
		id: "si_plan",
		quantity: 1,
		current_period_start: PERIOD_START,
		current_period_end: PERIOD_END,
		price: {
			id: "price_plan",
			currency: "usd",
			unit_amount: 1500,
			recurring: { interval: "month", interval_count: 1 },
		},
		...overrides,
	};
}

/** A subscription as current Stripe API versions send it: the period lives on the item. */
function stripeSub(overrides: Record<string, unknown> = {}) {
	return {
		id: "sub_plan",
		object: "subscription",
		customer: "cus_plan",
		status: "active",
		cancel_at_period_end: false,
		pause_collection: null,
		metadata: { dashcommerceProductId: "prod_plan" },
		items: { data: [item()] },
		...overrides,
	};
}

function stripeShop() {
	return makeRouteContext({
		"settings:paymentProvider": "stripe",
		"settings:stripeSecretKey": "sk_test_sub_period",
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

function storedSub(getCol: (name: string) => Map<string, unknown>): Subscription {
	const rows = [...getCol("subscriptions").values()] as Subscription[];
	expect(rows).toHaveLength(1);
	return rows[0] as Subscription;
}

const iso = (secs: number) => new Date(secs * 1000).toISOString();

describe("the billing period of a Stripe subscription", () => {
	it("comes from the subscription item on current API versions", async () => {
		const { ctx, getCol } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_period", stripeSub());

		const sub = storedSub(getCol);
		expect(sub.currentPeriodStart).toBe(iso(PERIOD_START));
		expect(sub.currentPeriodEnd).toBe(iso(PERIOD_END));
	});

	it("still reads the subscription's own fields on older API versions", async () => {
		const { ctx, getCol } = stripeShop();
		const { current_period_start: _start, current_period_end: _end, ...legacyItem } = item();
		await sendSubscriptionEvent(
			ctx,
			"evt_period_legacy",
			stripeSub({
				current_period_start: PERIOD_START,
				current_period_end: PERIOD_END,
				items: { data: [legacyItem] },
			}),
		);

		const sub = storedSub(getCol);
		expect(sub.currentPeriodStart).toBe(iso(PERIOD_START));
		expect(sub.currentPeriodEnd).toBe(iso(PERIOD_END));
	});

	it("uses the item whose period ends first when there are several", async () => {
		const { ctx, getCol } = stripeShop();
		const later = PERIOD_END + 30 * 86_400;
		await sendSubscriptionEvent(
			ctx,
			"evt_period_items",
			stripeSub({
				items: {
					data: [item({ id: "si_later", current_period_end: later }), item({ id: "si_first" })],
				},
			}),
		);

		expect(storedSub(getCol).currentPeriodEnd).toBe(iso(PERIOD_END));
	});

	it("keeps the stored period when an event carries none", async () => {
		const { ctx, getCol } = stripeShop();
		await sendSubscriptionEvent(ctx, "evt_period_first", stripeSub());
		const { current_period_start: _start, current_period_end: _end, ...bareItem } = item();
		await sendSubscriptionEvent(
			ctx,
			"evt_period_none",
			stripeSub({ cancel_at_period_end: true, items: { data: [bareItem] } }),
		);

		const sub = storedSub(getCol);
		expect(sub.cancelAtPeriodEnd).toBe(true);
		expect(sub.currentPeriodStart).toBe(iso(PERIOD_START));
		expect(sub.currentPeriodEnd).toBe(iso(PERIOD_END));
	});
});
