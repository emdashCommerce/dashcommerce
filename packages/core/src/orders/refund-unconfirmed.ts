/**
 * One unconfirmed refund per order, held on the server.
 *
 * When the admin refund route can't tell whether a refund went through (a
 * timeout, a provider 5xx, a crash after sending), it records the attempt
 * here. Until that same refund request id ends recorded or refused, the
 * route refuses any other refund for the order, so a reload, another tab or
 * another admin can't refund the customer twice.
 */

import type { PluginContext } from "emdash";

export interface UnconfirmedRefund {
	refundRequestId: string;
	/** Minor units. */
	amount: number;
	currency: string;
	reason?: string;
	restock?: boolean;
	/** Per-line refunds as the request sent them (minor units), for API callers. */
	lineItemRefunds?: Array<{
		orderItemId: string;
		quantity: number;
		amount: number;
		currency: string;
	}>;
	/** ISO time of the first unconfirmed answer. */
	at: string;
}

function markerKey(orderId: string): string {
	return `refund-unconfirmed:${orderId}`;
}

export async function loadUnconfirmedRefund(
	ctx: PluginContext,
	orderId: string,
): Promise<UnconfirmedRefund | null> {
	return (await ctx.kv.get<UnconfirmedRefund>(markerKey(orderId))) ?? null;
}

export async function markRefundUnconfirmed(
	ctx: PluginContext,
	orderId: string,
	refund: UnconfirmedRefund,
): Promise<void> {
	await ctx.kv.set(markerKey(orderId), refund);
}

export async function clearUnconfirmedRefund(ctx: PluginContext, orderId: string): Promise<void> {
	await ctx.kv.delete(markerKey(orderId));
}
