/**
 * Public order-lookup routes.
 *
 *   GET /orders/by-draft?id={orderDraftId}
 *     - Polled by the thank-you page after Stripe confirmPayment()
 *       returns. Stripe's webhook + our order-create step can race with
 *       the redirect; the page retries every ~500ms until this returns
 *       `{ status: "ready", order, items }`.
 *     - Returns `{ status: "pending" }` while we're still waiting for
 *       the webhook to land.
 *     - Returns `{ status: "failed" }` if the draft snapshot is gone and
 *       no order was created (Stripe webhook never arrived / PI failed).
 *     - For a hosted payment with another provider, it also asks the
 *       provider whether the draft was paid, at most once every
 *       RETURN_CHECK_INTERVAL_MS, and settles a verified payment the way
 *       the webhook would. A late or missing webhook then no longer
 *       leaves the shopper waiting. Stripe drafts wait for the webhook.
 *
 * Access is keyed on `orderDraftId`, but that id travels in the
 * thank-you URL, so treat it as public: the "ready" response is reduced
 * to the fields the thank-you page renders (see toPublicOrder).
 *
 * Why a query string instead of `/orders/by-draft/:id`? emdash's
 * PluginRouteRegistry does an exact-string lookup on the route key — it
 * does NOT parse `:param` placeholders. A literal `:orderDraftId` in the
 * route key would never match a real draft id and every poll would 404.
 */

import type { PluginContext, RouteContext, StorageCollection } from "emdash";
import { orderItemFromStorage } from "../orders/order-item-storage";
import { isDueOnDelivery } from "../orders/pay-on-delivery";
import { verifyHostedCheckoutPayment } from "../payment-provider";
import { cardCheckOf } from "../subscriptions/card-check";
import type { Order, OrderItem } from "../types";
import { type CheckoutDraftSnapshot, draftKey } from "./checkout";
import { settleVerifiedHostedPayment } from "./webhook";

type OrdersStore = StorageCollection<Order>;
type OrderItemsStore = StorageCollection<OrderItem>;

function ordersStore(ctx: PluginContext): OrdersStore {
	return (ctx.storage as unknown as { orders: OrdersStore }).orders;
}

function orderItemsStore(ctx: PluginContext): OrderItemsStore {
	return (ctx.storage as unknown as { order_items: OrderItemsStore }).order_items;
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

/**
 * What the public thank-you poll is allowed to return.
 *
 * The route is unauthenticated: anyone holding the draft id (it sits in
 * the thank-you URL, browser history and Referer headers) can call it.
 * So the response carries only what the thank-you page renders: no
 * addresses, Stripe ids, IP, user agent, metadata or vendor splits.
 * The email is masked; the full address is in the receipt email.
 * Pickup details are the shop's own, so they are safe to show.
 */
export interface PublicOrderSummary {
	id: string;
	orderNumber: string;
	status: Order["status"];
	customerEmail: string;
	currency: Order["currency"];
	/** The rows above the total, as the receipt shows them (astro/order-total-rows.ts). */
	subtotal: Order["subtotal"];
	discountTotal: Order["discountTotal"];
	shippingTotal: Order["shippingTotal"];
	taxTotal: Order["taxTotal"];
	taxLines: Order["taxLines"];
	inclusiveTax?: Order["inclusiveTax"];
	total: Order["total"];
	/**
	 * A free trial started with a card check: what the check was, whether
	 * it has been refunded, when the trial ends, and (when the trial
	 * couldn't start) what to tell the shopper.
	 */
	freeTrial?: {
		cardCheck: { amount: number; currency: string };
		refunded: boolean;
		trialEndsAt: string;
		started: boolean;
		message?: string;
	};
	/** Set for local pickup orders: where and when to collect. */
	pickup?: Order["pickup"];
	/** The chosen shipping method's title, e.g. "Store pickup". */
	shippingMethodLabel?: string;
	/** Placed without paying: the total is due when the order is handed over. */
	dueOnDelivery?: true;
}

export interface PublicOrderItem {
	id: string;
	name: string;
	/** The options bought, e.g. `{ size: "M" }`. */
	attributes?: OrderItem["attributes"];
	quantity: number;
	total: OrderItem["total"];
}

/** "jane.doe@example.com" → "j***@example.com". */
export function maskEmail(email: string | undefined): string {
	if (!email) return "";
	const at = email.lastIndexOf("@");
	if (at <= 0) return "***";
	return `${email[0]}***${email.slice(at)}`;
}

export function toPublicOrder(order: Order): PublicOrderSummary {
	const check = cardCheckOf(order);
	return {
		id: order.id,
		orderNumber: order.orderNumber,
		status: order.status,
		customerEmail: maskEmail(order.customerEmail),
		currency: order.currency,
		subtotal: order.subtotal,
		discountTotal: order.discountTotal,
		shippingTotal: order.shippingTotal,
		taxTotal: order.taxTotal,
		taxLines: order.taxLines,
		...(order.inclusiveTax ? { inclusiveTax: order.inclusiveTax } : {}),
		total: order.total,
		...(check
			? {
					freeTrial: {
						cardCheck: { amount: check.amount, currency: check.currency },
						refunded: check.refund === "requested" || check.refund === "succeeded",
						trialEndsAt: check.trialEndsAt,
						started: check.subscription === "started",
						...(check.shopperMessage ? { message: check.shopperMessage } : {}),
					},
				}
			: {}),
		...(order.pickup ? { pickup: order.pickup } : {}),
		...(isDueOnDelivery(order) ? { dueOnDelivery: true as const } : {}),
		...(order.pickup && order.shippingMethodLabel
			? { shippingMethodLabel: order.shippingMethodLabel }
			: {}),
	};
}

export function toPublicOrderItem(item: OrderItem): PublicOrderItem {
	return {
		id: item.id,
		name: item.name,
		...(item.attributes ? { attributes: item.attributes } : {}),
		quantity: item.quantity,
		total: item.total,
	};
}

function parseDraftId(req: Request): string | null {
	const url = new URL(req.url);
	// Preferred: ?id=xxx (what the thank-you island sends).
	const qs = url.searchParams.get("id");
	if (qs) return qs;
	// Legacy fallback: older builds (or direct links) may still use the
	// path-param shape /orders/by-draft/xxx. This won't route here on
	// emdash (no `:param` matching) but the check is cheap and keeps the
	// helper robust for tests / future matchers.
	const parts = url.pathname.split("/").filter(Boolean);
	const idx = parts.lastIndexOf("by-draft");
	return idx === -1 ? null : (parts[idx + 1] ?? null);
}

/** How often the poll may ask the provider about one draft. */
export const RETURN_CHECK_INTERVAL_MS = 10_000;

function returnCheckKey(orderDraftId: string): string {
	return `return-check:${orderDraftId}`;
}

/** Drop the throttle key once the draft is settled or gone. Most drafts never set one. */
async function clearReturnCheck(ctx: PluginContext, orderDraftId: string): Promise<void> {
	if ((await ctx.kv.get<number>(returnCheckKey(orderDraftId))) !== null) {
		await ctx.kv.delete(returnCheckKey(orderDraftId));
	}
}

async function findReadyOrder(
	ctx: PluginContext,
	orderDraftId: string,
): Promise<{ status: "ready"; order: PublicOrderSummary; items: PublicOrderItem[] } | null> {
	// Query by metadata.orderDraftId — not a first-class index, so we
	// scan the most recent 200 orders (enough for any realistic race
	// window between Stripe confirm + webhook + page poll).
	const recent = await ordersStore(ctx).query({
		orderBy: { createdAt: "desc" },
		limit: 200,
	});
	const match = recent.items.find((r) => {
		const meta = (r.data as Order).metadata as { orderDraftId?: string } | undefined;
		return meta?.orderDraftId === orderDraftId;
	});
	if (!match) return null;
	const order = { ...(match.data as Order), id: match.id };
	const items = (
		await orderItemsStore(ctx).query({
			where: { orderId: order.id },
			limit: 200,
		})
	).items.map((r) => toPublicOrderItem(orderItemFromStorage(r.id, r.data as OrderItem)));
	return { status: "ready", order: toPublicOrder(order), items };
}

/**
 * Ask the provider whether a hosted draft was paid, and settle it when it
 * was. Returns true when this call created (or found) the order. Any other
 * outcome leaves the draft for the webhook and the next poll.
 */
async function settleOnReturn(
	ctx: PluginContext,
	orderDraftId: string,
	snapshot: CheckoutDraftSnapshot,
): Promise<boolean> {
	const { providerId, checkoutReference, cart } = snapshot;
	if (!providerId || providerId === "stripe" || !checkoutReference) return false;

	const now = Date.now();
	const lastCheck = await ctx.kv.get<number>(returnCheckKey(orderDraftId));
	if (typeof lastCheck === "number" && now - lastCheck < RETURN_CHECK_INTERVAL_MS) return false;
	await ctx.kv.set(returnCheckKey(orderDraftId), now);

	try {
		const verification = await verifyHostedCheckoutPayment(ctx, {
			providerId,
			draftId: orderDraftId,
			checkoutReference,
			// A card-check trial's shopper paid the check, not the cart total.
			amountMinor: snapshot.cardCheck?.amount ?? cart.total.amount,
			currency: cart.currency,
		});
		if (verification.status !== "verified") {
			if (verification.status === "review") {
				ctx.log.warn("Hosted payment did not match its checkout; waiting for the webhook", {
					providerId,
					orderDraftId,
					reason: verification.reason,
				});
			} else if (verification.status === "failed") {
				ctx.log.info("Provider reports the hosted payment failed; no order created", {
					providerId,
					orderDraftId,
					reason: verification.reason,
				});
			}
			return false;
		}
		const res = await settleVerifiedHostedPayment(ctx, verification.payment, cart.customerEmail);
		return res.ok;
	} catch (err) {
		ctx.log.warn("Could not settle the hosted payment on return; waiting for the webhook", {
			providerId,
			orderDraftId,
			error: err instanceof Error ? err.message : String(err),
		});
		return false;
	}
}

export const ordersPublicRoutes = {
	"orders/by-draft": {
		public: true,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = (_c ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const orderDraftId = parseDraftId(routeCtx.request);
			if (!orderDraftId) return json({ error: "Missing orderDraftId" }, 400);

			const ready = await findReadyOrder(ctx, orderDraftId);
			if (ready) {
				await clearReturnCheck(ctx, orderDraftId);
				return json(ready);
			}

			// No order yet — is the draft snapshot still around?
			const snapshot = await ctx.kv.get<CheckoutDraftSnapshot>(draftKey(orderDraftId));
			if (!snapshot) {
				await clearReturnCheck(ctx, orderDraftId);
				return json({ status: "failed" });
			}
			if (await settleOnReturn(ctx, orderDraftId, snapshot)) {
				const settled = await findReadyOrder(ctx, orderDraftId);
				if (settled) {
					await clearReturnCheck(ctx, orderDraftId);
					return json(settled);
				}
			}
			return json({ status: "pending" });
		},
	},
};
