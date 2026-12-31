/**
 * Re-quote the cart's selected shipping method against live zone/method
 * config. `recalculate` trusts `shippingMethod.amount` as stored; after
 * cart or rate-table changes that amount can be stale. Call at checkout
 * (and any time rates may have drifted) before finalizing totals.
 */

import type { PluginContext } from "emdash";
import type { CartState, ShippingMethod, ShippingZone } from "../types";
import { platformShippedItems } from "../vendors/shipping";
import { calculateRates, methodsForAddress, resolveShippingRates } from "./calculate";

/**
 * Pure helper: re-quote given methods already loaded (for unit tests).
 */
export function requoteShippingMethod(cart: CartState, methods: ShippingMethod[]): CartState {
	if (!cart.shippingMethod) return cart;
	const options = calculateRates({
		items: cart.items,
		currency: cart.currency,
		methods,
		couponsGiveFreeShipping: cart.coupons.some((c) => c.freeShipping && !c.vendorId),
	});
	const chosen = options.find((o) => o.methodId === cart.shippingMethod?.id);
	if (!chosen) {
		return { ...cart, shippingMethod: undefined };
	}
	return {
		...cart,
		shippingMethod: {
			id: chosen.methodId,
			label: chosen.label,
			amount: chosen.amount,
			...(chosen.pickup ? { pickup: chosen.pickup } : {}),
			...(chosen.payOnDelivery ? { payOnDelivery: true } : {}),
		},
	};
}

/**
 * Load zones/methods from storage and re-quote the selected method.
 * Clears `shippingMethod` when the address no longer matches a zone or
 * the method is no longer offered.
 */
export async function requoteShipping(ctx: PluginContext, cart: CartState): Promise<CartState> {
	if (!cart.shippingMethod) return cart;
	if (!cart.shippingAddress) {
		return { ...cart, shippingMethod: undefined };
	}
	// Quoted from the lines the platform ships, so a vendor's items do not
	// change a weight-based or free-over-threshold rate. With nothing of its
	// own left to ship, a method chosen earlier no longer applies.
	const items = await platformShippedItems(ctx, cart.items);
	if (!items.some((item) => !item.isDigital)) {
		return { ...cart, shippingMethod: undefined };
	}

	const zonesStore = (
		ctx.storage as unknown as {
			shipping_zones: {
				query(opts: { limit: number }): Promise<{
					items: Array<{ id: string; data: ShippingZone }>;
				}>;
			};
		}
	).shipping_zones;
	const methodsStore = (
		ctx.storage as unknown as {
			shipping_methods: {
				query(opts: { limit: number }): Promise<{
					items: Array<{ id: string; data: ShippingMethod }>;
				}>;
			};
		}
	).shipping_methods;

	const zones = (await zonesStore.query({ limit: 200 })).items.map((r) => ({
		...r.data,
		id: r.id,
	}));
	// The zone's methods plus pickups of other zones that cover the address,
	// so a chosen pickup from a broader zone survives the re-quote.
	const offered = methodsForAddress(
		cart.shippingAddress,
		zones,
		(await methodsStore.query({ limit: 200 })).items.map((r) => ({ ...r.data, id: r.id })),
	);
	if (!offered) {
		return { ...cart, shippingMethod: undefined };
	}

	const options = await resolveShippingRates({
		ctx,
		cart: { ...cart, items },
		methods: offered.methods,
	});
	const chosen = options.find((o) => o.methodId === cart.shippingMethod?.id);
	if (!chosen) {
		return { ...cart, shippingMethod: undefined };
	}
	return {
		...cart,
		shippingMethod: {
			id: chosen.methodId,
			label: chosen.label,
			amount: chosen.amount,
			...(chosen.pickup ? { pickup: chosen.pickup } : {}),
			...(chosen.payOnDelivery ? { payOnDelivery: true } : {}),
		},
	};
}
