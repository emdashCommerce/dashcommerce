import type { PluginContext } from "emdash";
import { clear as clearCart } from "../cart/store";
import { getOrCreateSigningSecret, hmacHex } from "../downloads/tokens";
import type { CartState } from "../types";
import { randomId } from "../util/ids";
import { updateKv } from "../util/versioned-kv";
import { clientAddress } from "../vendors/applications";
import { createOrderFromPaymentIntent } from "./create";
import { PAY_ON_DELIVERY } from "./pay-on-delivery";

// Each order placed without paying sends an email, so these are limited per
// network, per recipient and per store.
export const FREE_ORDERS_PER_HOUR = 10;
export const FREE_ORDERS_PER_EMAIL_PER_HOUR = 3;
export const FREE_ORDERS_PER_DAY = 1000;
const HOUR_MS = 3_600_000;
// A claim older than this belongs to a request that died; the cart can try again.
const CLAIM_MS = 300_000;
const LIMIT_SECRET_KEY = "state:freeOrderSecret";

function refuse(status: number, error: string, code: string, extra: Record<string, unknown> = {}) {
	return Response.json({ error, code, ...extra }, { status });
}

/**
 * Place an order for a cart that costs nothing (free downloads, or a coupon
 * that covers everything). No payment provider is involved: the order is
 * created as paid, which grants its downloads and sends the receipt, and the
 * shopper goes straight to the thank-you page.
 *
 * With `payOnDelivery` the same goes for a cart that does cost something: the
 * order is created unpaid, for the shopper to pay whoever hands it over. The
 * caller checks that the chosen shipping method allows it.
 */
export async function placeFreeOrder(
	ctx: PluginContext,
	cart: CartState,
	request: Request,
	siteUrl: string,
	payOnDelivery = false,
): Promise<Response> {
	if (cart.items.some((line) => line.subscriptionConfig)) {
		return refuse(
			409,
			payOnDelivery
				? "A subscription can't be paid on delivery."
				: "A subscription needs a payment method, even when the first payment is free.",
			"free_subscription",
		);
	}
	const email = cart.customerEmail ?? "";
	const ships = cart.items.some((line) => !line.isDigital);
	const shippingAddress = ships
		? cart.shippingAddress
		: (cart.shippingAddress ?? cart.billingAddress);
	const missing = [
		...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? [] : ["email"]),
		...(cart.billingAddress && shippingAddress ? [] : ["address"]),
	];
	if (missing.length > 0) {
		return refuse(
			409,
			`${payOnDelivery ? "An order to pay on delivery" : "A free order still"} needs the customer's ${missing.join(" and ")}. Send them with cart/contact.`,
			"customer_details_required",
			{ missing },
		);
	}

	const now = Date.now();
	// One cart, one order: the claim is per cart version and stays after the order is placed,
	// so a request that read the cart before it was cleared cannot place it again.
	// shortcut: one small KV key is left per free order; add a sweep if free orders run to millions.
	const claimKey = `state:freeOrder:claim:${cart.sessionId}:${cart.updatedAt}`;
	const claimed = await updateKv<number>(ctx, claimKey, (at) =>
		at !== null && at > now - CLAIM_MS ? null : now,
	);
	if (!claimed) {
		return refuse(409, "This order is already being placed.", "free_order_in_progress");
	}
	let placedOrder = false;
	try {
		const secret = await getOrCreateSigningSecret(ctx, LIMIT_SECRET_KEY);
		const hourly = (list: number[] | null, limit: number) => {
			const recent = (list ?? []).filter((t) => t > now - HOUR_MS);
			return recent.length >= limit ? null : [...recent, now];
		};
		const network = `state:freeOrder:ip:${await hmacHex(secret, clientAddress(request) ?? "unknown")}`;
		const recipient = `state:freeOrder:email:${await hmacHex(secret, email.toLowerCase().replace(/\+[^@]*@/, "@"))}`;
		const day = `state:freeOrder:day:${new Date(now).toISOString().slice(0, 10)}`;
		const allowed =
			(await updateKv<number[]>(ctx, network, (l) => hourly(l, FREE_ORDERS_PER_HOUR))) &&
			(await updateKv<number[]>(ctx, recipient, (l) =>
				hourly(l, FREE_ORDERS_PER_EMAIL_PER_HOUR),
			)) &&
			(await updateKv<number>(ctx, day, (n) =>
				(n ?? 0) >= FREE_ORDERS_PER_DAY ? null : (n ?? 0) + 1,
			));
		if (!allowed) {
			return refuse(
				429,
				payOnDelivery
					? "Too many orders to pay on delivery right now. Please pay online, or try again in an hour."
					: "Too many free orders right now. Please try again in an hour.",
				"free_order_limit",
			);
		}
		const placed = await createFreeOrder(ctx, cart, email, shippingAddress, siteUrl, payOnDelivery);
		placedOrder = true;
		return placed;
	} finally {
		// Refused or failed: release the claim so the shopper can try again.
		if (!placedOrder) await ctx.kv.delete(claimKey);
	}
}

async function createFreeOrder(
	ctx: PluginContext,
	cart: CartState,
	email: string,
	shippingAddress: CartState["shippingAddress"],
	siteUrl: string,
	payOnDelivery: boolean,
): Promise<Response> {
	const orderDraftId = randomId();
	const providerId = payOnDelivery ? PAY_ON_DELIVERY : "free";
	// Nothing for a free cart. To be paid on delivery, what is due.
	const amount = payOnDelivery ? cart.total.amount : 0;
	const { order } = await createOrderFromPaymentIntent(ctx, {
		paymentIntent: {
			id: `${providerId}_${orderDraftId}`,
			amount,
			amount_received: amount,
			currency: cart.currency.toLowerCase(),
			status: "succeeded",
			receipt_email: email,
			metadata: { providerId, checkoutReference: orderDraftId },
			payment_method_types: [providerId],
		},
		cartSnapshot: { ...cart, shippingAddress },
		orderDraftId,
	});
	try {
		await clearCart(ctx, cart.sessionId);
	} catch (err) {
		ctx.log.warn("Failed to clear cart after a free order", {
			orderId: order.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
	return Response.json({
		kind: "redirect",
		...(payOnDelivery ? { payOnDelivery: true } : { free: true }),
		url: `${siteUrl}/thank-you/${encodeURIComponent(orderDraftId)}`,
		orderDraftId,
	});
}
