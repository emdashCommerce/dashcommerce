import type { PluginContext } from "emdash";
import { clear as clearCart } from "../cart/store";
import { getOrCreateSigningSecret, hmacHex } from "../downloads/tokens";
import type { CartState } from "../types";
import { randomId } from "../util/ids";
import { updateKv } from "../util/versioned-kv";
import { clientAddress } from "../vendors/applications";
import { createOrderFromPaymentIntent } from "./create";

/** Free orders one network can place in an hour: each one sends an email. */
export const FREE_ORDERS_PER_HOUR = 10;
const HOUR_MS = 3_600_000;
const LIMIT_SECRET_KEY = "state:freeOrderSecret";

function refuse(status: number, error: string, code: string, extra: Record<string, unknown> = {}) {
	return Response.json({ error, code, ...extra }, { status });
}

/**
 * Place an order for a cart that costs nothing (free downloads, or a coupon
 * that covers everything). No payment provider is involved: the order is
 * created as paid, which grants its downloads and sends the receipt, and the
 * shopper goes straight to the thank-you page.
 */
export async function placeFreeOrder(
	ctx: PluginContext,
	cart: CartState,
	request: Request,
	siteUrl: string,
): Promise<Response> {
	if (cart.items.some((line) => line.subscriptionConfig)) {
		return refuse(
			409,
			"A subscription needs a payment method, even when the first payment is free.",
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
			`A free order still needs the customer's ${missing.join(" and ")}. Send them with cart/contact.`,
			"customer_details_required",
			{ missing },
		);
	}

	const secret = await getOrCreateSigningSecret(ctx, LIMIT_SECRET_KEY);
	const key = `state:freeOrder:ip:${await hmacHex(secret, clientAddress(request) ?? "unknown")}`;
	const now = Date.now();
	const allowed = await updateKv<number[]>(ctx, key, (list) => {
		const recent = (list ?? []).filter((t) => t > now - HOUR_MS);
		return recent.length >= FREE_ORDERS_PER_HOUR ? null : [...recent, now];
	});
	if (!allowed) {
		return refuse(
			429,
			"Too many free orders from your network. Please try again in an hour.",
			"free_order_limit",
		);
	}

	const orderDraftId = randomId();
	const { order } = await createOrderFromPaymentIntent(ctx, {
		paymentIntent: {
			id: `free_${orderDraftId}`,
			amount: 0,
			amount_received: 0,
			currency: cart.currency.toLowerCase(),
			status: "succeeded",
			receipt_email: email,
			metadata: { providerId: "free", checkoutReference: orderDraftId },
			payment_method_types: ["free"],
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
		free: true,
		url: `${siteUrl}/thank-you/${encodeURIComponent(orderDraftId)}`,
		orderDraftId,
	});
}
