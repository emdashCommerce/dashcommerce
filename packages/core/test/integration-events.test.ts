import { describe, expect, it } from "bun:test";
import { money, zero } from "../src/money";
import { createOrderFromPaymentIntent } from "../src/orders/create";
import {
	cancelledEventId,
	emitOrderCancelled,
	emitOrderPaid,
	emitOrderRefunded,
	listIntegrationEvents,
	paidEventId,
	recordIntegrationEvent,
	refundedEventId,
} from "../src/orders/integration-events";
import { applyOrderStatusChange } from "../src/orders/transition";
import type { CartState, IntegrationEvent, Order } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

function usd(amount: number) {
	return money("USD", amount);
}

function sampleOrder(id = "ord_paid"): Order {
	const now = "2026-04-01T12:00:00.000Z";
	return {
		id,
		orderNumber: "1001",
		status: "processing",
		paymentStatus: "paid",
		customerId: "cus_1",
		customerEmail: "ada@example.com",
		currency: "USD",
		billingAddress: {
			firstName: "Ada",
			lastName: "Lovelace",
			line1: "1 St",
			city: "NYC",
			region: "NY",
			country: "US",
			postalCode: "10001",
		},
		shippingAddress: {
			firstName: "Ada",
			lastName: "Lovelace",
			line1: "1 St",
			city: "NYC",
			region: "NY",
			country: "US",
			postalCode: "10001",
		},
		subtotal: usd(2000),
		discountTotal: zero("USD"),
		shippingTotal: zero("USD"),
		taxTotal: zero("USD"),
		total: usd(2000),
		paidTotal: usd(2000),
		refundedTotal: zero("USD"),
		taxLines: [],
		couponCodes: [],
		stripePaymentIntentId: `pi_${id}`,
		createdAt: now,
		updatedAt: now,
		paidAt: now,
	};
}

describe("integration_events outbox", () => {
	it("is idempotent on eventId", async () => {
		const { ctx, getCol } = makeRouteContext({});
		const order = sampleOrder();
		await emitOrderPaid(ctx, order);
		await emitOrderPaid(ctx, order);
		const rows = [...getCol("integration_events").values()] as IntegrationEvent[];
		expect(rows).toHaveLength(1);
		expect(rows[0]?.eventId).toBe(paidEventId(order.id));
		expect(rows[0]?.type).toBe("order.paid");
	});

	it("lists events since a cursor timestamp", async () => {
		const { ctx } = makeRouteContext({});
		await recordIntegrationEvent(ctx, {
			eventId: paidEventId("ord_a"),
			type: "order.paid",
			orderId: "ord_a",
			payload: {},
		});
		await recordIntegrationEvent(ctx, {
			eventId: cancelledEventId("ord_b"),
			type: "order.cancelled",
			orderId: "ord_b",
			payload: {},
		});
		const all = await listIntegrationEvents(ctx, { limit: 50 });
		expect(all.items.length).toBe(2);
		const later = all.items[1];
		expect(later).toBeDefined();
		if (!later) return;
		const since = later.createdAt;
		const filtered = await listIntegrationEvents(ctx, { since, limit: 50 });
		expect(filtered.items.some((e) => e.orderId === later.orderId)).toBe(true);
	});

	it("writes order.paid when a payment creates an order", async () => {
		const { ctx, getCol } = makeRouteContext({});
		const address = {
			firstName: "Ada",
			lastName: "Lovelace",
			line1: "Ngong Road",
			city: "Nairobi",
			country: "KE",
			postalCode: "00100",
		};
		const cart: CartState = {
			sessionId: "sess_ev",
			currency: "KES",
			customerEmail: "ada@example.com",
			billingAddress: address,
			shippingAddress: address,
			items: [
				{
					lineId: "line_1",
					productId: "prod_ticket",
					quantity: 1,
					title: "Matchday ticket",
					isDigital: true,
					unitPrice: money("KES", 150000),
					lineSubtotal: money("KES", 150000),
				},
			],
			coupons: [],
			taxLines: [],
			subtotal: money("KES", 150000),
			discountTotal: zero("KES"),
			shippingTotal: zero("KES"),
			taxTotal: zero("KES"),
			total: money("KES", 150000),
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		const { order, duplicate } = await createOrderFromPaymentIntent(ctx, {
			paymentIntent: {
				id: "pi_ev_1",
				amount: 150000,
				amount_received: 150000,
				currency: "kes",
				status: "succeeded",
				receipt_email: "ada@example.com",
				metadata: { orderDraftId: "draft_ev_1" },
			},
			cartSnapshot: cart,
			orderDraftId: "draft_ev_1",
		});
		expect(duplicate).toBe(false);
		const rows = [...getCol("integration_events").values()] as IntegrationEvent[];
		expect(rows.some((r) => r.eventId === paidEventId(order.id) && r.type === "order.paid")).toBe(
			true,
		);

		await createOrderFromPaymentIntent(ctx, {
			paymentIntent: {
				id: "pi_ev_1",
				amount: 150000,
				amount_received: 150000,
				currency: "kes",
				status: "succeeded",
				receipt_email: "ada@example.com",
				metadata: { orderDraftId: "draft_ev_1" },
			},
			cartSnapshot: cart,
			orderDraftId: "draft_ev_1",
		});
		expect(getCol("integration_events").size).toBe(1);
	});

	it("writes order.cancelled on a status change to cancelled", async () => {
		const { ctx, getCol } = makeRouteContext({});
		const order = sampleOrder("ord_cancel");
		getCol("orders").set(order.id, order);
		const { order: updated } = await applyOrderStatusChange(ctx, order.id, "cancelled");
		await emitOrderCancelled(ctx, updated);
		const rows = [...getCol("integration_events").values()] as IntegrationEvent[];
		expect(rows.some((r) => r.eventId === cancelledEventId(order.id))).toBe(true);
	});

	it("writes order.refunded from a refund row", async () => {
		const { ctx } = makeRouteContext({});
		const order = sampleOrder("ord_ref");
		await emitOrderRefunded(ctx, order, "ref_1", { amount: usd(500) });
		const listed = await listIntegrationEvents(ctx, { type: "order.refunded" });
		expect(listed.items).toHaveLength(1);
		expect(listed.items[0]?.eventId).toBe(refundedEventId("ord_ref", "ref_1"));
	});
});
