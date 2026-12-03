/**
 * From Stripe API version 2025-03-31 an invoice names its subscription under
 * `parent.subscription_details`, not at the top level, and its own
 * `period_start`/`period_end` aren't the subscription period. Subscription
 * invoices must still be recorded and the period read from their lines.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import type { StripeInvoice } from "../src/stripe/subscriptions";
import { invoiceSubscriptionId, invoiceSubscriptionPeriod } from "../src/stripe/subscriptions";
import { subsStore, upsertInvoiceFromStripe } from "../src/subscriptions/create";
import type { Subscription } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

const START = 1_767_225_600;
const END = 1_769_904_000;

/** A paid renewal invoice as API version 2025-03-31 and later sends it. */
function currentApiInvoice(overrides: Partial<StripeInvoice> = {}): StripeInvoice {
	return {
		id: "in_current",
		customer: "cus_member",
		status: "paid",
		amount_paid: 50000,
		amount_due: 50000,
		currency: "kes",
		attempt_count: 1,
		attempted: true,
		billing_reason: "subscription_cycle",
		// The invoice's own period isn't the subscription period.
		period_start: START,
		period_end: START,
		parent: {
			type: "subscription_details",
			subscription_details: { subscription: "sub_member" },
		},
		lines: {
			data: [
				{
					period: { start: START, end: END },
					parent: {
						type: "subscription_item_details",
						subscription_item_details: { subscription: "sub_member" },
					},
				},
			],
		},
		...overrides,
	};
}

async function shopWithSubscription() {
	const h = makeRouteContext({});
	const ctx = h.ctx as unknown as PluginContext;
	const sub: Subscription = {
		id: "local_sub",
		stripeSubscriptionId: "sub_member",
		customerId: "cust_1",
		productId: "prod_plan",
		status: "active",
		currency: "KES",
		unitAmount: { currency: "KES", amount: 50000 },
		quantity: 1,
		interval: "month",
		intervalCount: 1,
		currentPeriodStart: new Date((START - 2_678_400) * 1000).toISOString(),
		currentPeriodEnd: new Date(START * 1000).toISOString(),
		cancelAtPeriodEnd: false,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	};
	await subsStore(ctx).put(sub.id, sub);
	return { ...h, ctx };
}

describe("reading a Stripe invoice on any API version", () => {
	it("finds the subscription under parent, or at the top level on older versions", () => {
		expect(invoiceSubscriptionId(currentApiInvoice())).toBe("sub_member");
		expect(
			invoiceSubscriptionId(currentApiInvoice({ parent: null, subscription: "sub_old" })),
		).toBe("sub_old");
		expect(invoiceSubscriptionId(currentApiInvoice({ parent: null }))).toBeUndefined();
	});

	it("takes the period from the subscription lines, not the invoice's own dates", () => {
		expect(invoiceSubscriptionPeriod(currentApiInvoice())).toEqual({ start: START, end: END });
		// No line periods: the invoice's own dates, when they span something.
		expect(
			invoiceSubscriptionPeriod(
				currentApiInvoice({ lines: { data: [] }, period_start: START, period_end: END }),
			),
		).toEqual({ start: START, end: END });
		expect(invoiceSubscriptionPeriod(currentApiInvoice({ lines: { data: [] } }))).toBeUndefined();
	});
});

describe("recording a Stripe subscription invoice", () => {
	it("records an invoice that names its subscription under parent and moves the period", async () => {
		const { ctx, getCol } = await shopWithSubscription();

		const record = await upsertInvoiceFromStripe(ctx, currentApiInvoice());

		expect(record?.subscriptionId).toBe("local_sub");
		expect([...getCol("subscription_invoices").values()]).toHaveLength(1);
		const sub = getCol("subscriptions").get("local_sub") as unknown as Subscription;
		expect(sub.currentPeriodStart).toBe(new Date(START * 1000).toISOString());
		expect(sub.currentPeriodEnd).toBe(new Date(END * 1000).toISOString());
	});

	it("still records an invoice in the older shape", async () => {
		const { ctx, getCol } = await shopWithSubscription();
		await upsertInvoiceFromStripe(
			ctx,
			currentApiInvoice({ parent: null, subscription: "sub_member", period_end: END }),
		);
		expect([...getCol("subscription_invoices").values()]).toHaveLength(1);
	});
});
