/**
 * Hosted checkout has its own shipping step, so the order summary must
 * not list the shipping options a second time. The embedded Stripe form
 * has no shipping step and keeps the summary's picker.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RouteContext } from "emdash";
import { shippingTotalRow, showsShippingOptions } from "../src/astro/islands/CheckoutSidebarIsland";
import sandbox from "../src/sandbox-entry";
import type { CartState } from "../src/types";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

const kes = (amount: number) => ({ amount, currency: "KES" });
const format = (m: { amount: number; currency: string }) =>
	`${m.currency} ${(m.amount / 100).toFixed(2)}`;

describe("which summary lists shipping options", () => {
	it("lists them when the picker is on and there are options for the address", () => {
		expect(showsShippingOptions(true, true, 2)).toBe(true);
	});

	it("doesn't list them with the picker off, without an address, or with no options", () => {
		expect(showsShippingOptions(false, true, 2)).toBe(false);
		expect(showsShippingOptions(true, false, 2)).toBe(false);
		expect(showsShippingOptions(true, true, 0)).toBe(false);
	});
});

describe("the summary's shipping row", () => {
	it("names the chosen option when the picker is off", () => {
		expect(shippingTotalRow(false, { label: "Standard shipping" }, kes(500), format)).toEqual({
			label: "Shipping · Standard shipping",
			value: "KES 5.00",
		});
	});

	it("reads Free for a zero-priced option such as free pickup", () => {
		expect(shippingTotalRow(false, { label: "Store pickup" }, kes(0), format)).toEqual({
			label: "Shipping · Store pickup",
			value: "Free",
		});
	});

	it("keeps the plain row with the picker on, as before", () => {
		expect(shippingTotalRow(true, { label: "Standard shipping" }, kes(500), format)).toEqual({
			label: "Shipping",
			value: "KES 5.00",
		});
		expect(shippingTotalRow(true, { label: "Store pickup" }, kes(0), format)).toBeNull();
	});

	it("shows nothing before an option is chosen and while shipping is free", () => {
		expect(shippingTotalRow(false, undefined, kes(0), format)).toBeNull();
	});
});

describe("through the cart routes", () => {
	it("names the option the hosted form picked, from the cart the summary reads", async () => {
		const { ctx, getCol } = makeRouteContext({});
		const now = new Date().toISOString();
		getCol("shipping_zones").set("zone_ke", {
			name: "Kenya",
			locations: [{ country: "KE" }],
			order: 0,
			createdAt: now,
			updatedAt: now,
		});
		getCol("shipping_methods").set("standard", {
			zoneId: "zone_ke",
			title: "Standard delivery",
			order: 0,
			enabled: true,
			config: { type: "flat_rate", amount: kes(30000) },
			createdAt: now,
			updatedAt: now,
		});
		const sessionId = "sess_shipping_once";
		await ctx.kv.set(`cart:${sessionId}`, ticketCart(sessionId));

		// The hosted form's shipping step posts the choice; the summary then
		// refetches the cart and must name it without listing the options.
		const routeCtx = {
			...ctx,
			request: new Request("http://test/cart/shipping-method", {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: `dashcommerce_sid=${sessionId}` },
			}),
			input: { methodId: "standard" },
		} as unknown as RouteContext;
		const res = (await sandbox.routes["cart/shipping-method"].handler(routeCtx, ctx)) as Response;
		expect(res.status).toBe(200);
		const { cart } = (await res.json()) as { cart: CartState };

		expect(shippingTotalRow(false, cart.shippingMethod, cart.shippingTotal, format)).toEqual({
			label: "Shipping · Standard delivery",
			value: "KES 300.00",
		});
	});
});

describe("wiring", () => {
	it("the Astro wrapper passes the prop and the starter turns it off for hosted checkout", () => {
		const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
		expect(read("../src/astro/components/CheckoutSidebar.astro")).toContain(
			"shippingPicker={shippingPicker}",
		);
		expect(read("../../starter/src/pages/checkout.astro")).toMatch(
			/<CheckoutSidebar\b[^>]*\bshippingPicker=\{useStripeElements\}/,
		);
	});

	it("the hosted form refreshes the summary as soon as a new location is saved", () => {
		const form = readFileSync(
			fileURLToPath(new URL("../src/astro/components/HostedCheckoutForm.astro", import.meta.url)),
			"utf8",
		);
		const saved = form.indexOf("(await locRes.json())");
		const rates = form.indexOf("`${API}/cart/shipping-methods`", saved);
		const refresh = form.indexOf('"dashcommerce:cart-updated"', saved);
		expect(saved).toBeGreaterThan(-1);
		// Before the rates are fetched, so a location with no rates still
		// clears the old shipping from the summary.
		expect(refresh).toBeGreaterThan(saved);
		expect(refresh).toBeLessThan(rates);
	});
});
