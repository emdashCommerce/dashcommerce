/**
 * A subscription records what each period charges, everything included,
 * so the admin and the customer portal show the real renewal amount (the
 * product price alone left out tax and shipping).
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import type { StripeSubscription } from "../src/stripe/subscriptions";
import { upsertFromStripe } from "../src/subscriptions/create";
import { renewalAmountOf } from "../src/subscriptions/renewal-amount";
import type { Subscription } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

const kes = (amount: number) => ({ currency: "KES", amount });

function item(id: string, unitAmount: number, quantity = 1) {
	return {
		id,
		quantity,
		current_period_start: 1796256000,
		current_period_end: 1798934400,
		price: {
			id: `price_${id}`,
			currency: "kes",
			unit_amount: unitAmount,
			recurring: { interval: "month", interval_count: 1 },
		},
	};
}

function stripeSub(items: ReturnType<typeof item>[]): StripeSubscription {
	return {
		id: "sub_box",
		object: "subscription",
		customer: "cus_box",
		status: "active",
		cancel_at_period_end: false,
		pause_collection: null,
		metadata: { dashcommerceProductId: "prod_box" },
		items: { data: items },
	} as unknown as StripeSubscription;
}

describe("renewal amount on a Stripe subscription", () => {
	it("adds up every recurring item: product, tax and shipping", async () => {
		const { ctx } = makeRouteContext({});
		const sub = await upsertFromStripe(
			ctx as unknown as PluginContext,
			stripeSub([item("box", 300000), item("vat", 48000), item("ship", 50000)]),
		);
		expect(sub.unitAmount).toEqual(kes(300000));
		expect(sub.renewalAmount).toEqual(kes(398000));
		expect(renewalAmountOf(sub)).toEqual(kes(398000));
	});

	it("counts the quantity of each item", async () => {
		const { ctx } = makeRouteContext({});
		const sub = await upsertFromStripe(
			ctx as unknown as PluginContext,
			stripeSub([item("box", 300000, 2), item("vat", 96000)]),
		);
		expect(sub.renewalAmount).toEqual(kes(696000));
	});
});

describe("renewalAmountOf", () => {
	it("falls back to price times quantity for a row saved before it was recorded", () => {
		const legacy = { unitAmount: kes(300000), quantity: 2 } as Pick<
			Subscription,
			"renewalAmount" | "unitAmount" | "quantity"
		>;
		expect(renewalAmountOf(legacy)).toEqual(kes(600000));
	});
});
