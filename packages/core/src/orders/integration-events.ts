/**
 * Integration outbox — idempotent order events for authorised extensions.
 *
 * EmDash does not let one plugin invoke another's routes in-process
 * (`PluginContext` has no `invokeRoute`). Extensions call core over HTTP
 * with `X-DashCommerce-Extension-Secret` (see `routes/extension-api.ts`).
 */

import type { PluginContext, StorageCollection } from "emdash";
import type { IntegrationEvent, IntegrationEventType, Order } from "../types";
import { randomId } from "../util/ids";
import { isUniqueViolation } from "../util/storage";

type EventsStore = StorageCollection<IntegrationEvent>;

function eventsStore(ctx: PluginContext): EventsStore | null {
	const store = (ctx.storage as unknown as { integration_events?: EventsStore }).integration_events;
	return store ?? null;
}

export function paidEventId(orderId: string): string {
	return `order:${orderId}:paid`;
}

export function cancelledEventId(orderId: string): string {
	return `order:${orderId}:cancelled`;
}

export function refundedEventId(orderId: string, refundId: string): string {
	return `order:${orderId}:refund:${refundId}`;
}

export function refundedStatusEventId(orderId: string): string {
	return `order:${orderId}:status:refunded`;
}

export async function recordIntegrationEvent(
	ctx: PluginContext,
	input: {
		eventId: string;
		type: IntegrationEventType;
		orderId: string;
		payload?: Record<string, unknown>;
	},
): Promise<void> {
	const store = eventsStore(ctx);
	if (!store) return;
	try {
		const id = randomId();
		await store.put(id, {
			id,
			eventId: input.eventId,
			type: input.type,
			orderId: input.orderId,
			payload: input.payload ?? {},
			createdAt: new Date().toISOString(),
		});
	} catch (err) {
		if (isUniqueViolation(err)) return;
		ctx.log.warn("integration event write failed", {
			eventId: input.eventId,
			type: input.type,
			orderId: input.orderId,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

export function orderPaidPayload(order: Order): Record<string, unknown> {
	return {
		orderNumber: order.orderNumber,
		status: order.status,
		paymentStatus: order.paymentStatus,
		currency: order.currency,
		total: order.total,
	};
}

export async function emitOrderPaid(ctx: PluginContext, order: Order): Promise<void> {
	await recordIntegrationEvent(ctx, {
		eventId: paidEventId(order.id),
		type: "order.paid",
		orderId: order.id,
		payload: orderPaidPayload(order),
	});
}

export async function emitOrderCancelled(ctx: PluginContext, order: Order): Promise<void> {
	await recordIntegrationEvent(ctx, {
		eventId: cancelledEventId(order.id),
		type: "order.cancelled",
		orderId: order.id,
		payload: { status: order.status, paymentStatus: order.paymentStatus },
	});
}

export async function emitOrderRefunded(
	ctx: PluginContext,
	order: Order,
	refundId: string,
	extra: Record<string, unknown> = {},
): Promise<void> {
	await recordIntegrationEvent(ctx, {
		eventId: refundedEventId(order.id, refundId),
		type: "order.refunded",
		orderId: order.id,
		payload: {
			refundId,
			status: order.status,
			paymentStatus: order.paymentStatus,
			refundedTotal: order.refundedTotal,
			...extra,
		},
	});
}

export async function emitOrderRefundedStatus(ctx: PluginContext, order: Order): Promise<void> {
	await recordIntegrationEvent(ctx, {
		eventId: refundedStatusEventId(order.id),
		type: "order.refunded",
		orderId: order.id,
		payload: { status: order.status, paymentStatus: order.paymentStatus },
	});
}

export async function listIntegrationEvents(
	ctx: PluginContext,
	options: {
		since?: string;
		type?: IntegrationEventType;
		orderId?: string;
		limit?: number;
		cursor?: string;
	} = {},
): Promise<{ items: IntegrationEvent[]; cursor?: string; hasMore: boolean }> {
	const store = eventsStore(ctx);
	if (!store) return { items: [], hasMore: false };
	const limit = Math.min(100, Math.max(1, options.limit ?? 50));
	const where: Record<string, string> = {};
	if (options.type) where.type = options.type;
	if (options.orderId) where.orderId = options.orderId;
	const result = await store.query({
		...(Object.keys(where).length > 0 ? { where } : {}),
		limit: 200,
		...(options.cursor ? { cursor: options.cursor } : {}),
	});
	let items = result.items.map((row) => ({ ...(row.data as IntegrationEvent), id: row.id }));
	const since = options.since;
	if (since) {
		items = items.filter((e) => e.createdAt >= since);
	}
	items.sort((a, b) => {
		const byTime = a.createdAt.localeCompare(b.createdAt);
		if (byTime !== 0) return byTime;
		return a.id.localeCompare(b.id);
	});
	const sliced = items.slice(0, limit);
	return {
		items: sliced,
		cursor: result.cursor,
		hasMore: items.length > limit || Boolean(result.hasMore),
	};
}
