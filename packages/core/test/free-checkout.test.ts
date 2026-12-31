/**
 * A cart that costs nothing (free downloads) checks out without a payment
 * provider: the order is created at once, its downloads are granted and the
 * shopper goes straight to the thank-you page.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RouteContext } from "emdash";
import sandbox from "../src/sandbox-entry";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

const settings = {
	"settings:paymentProvider": "stripe",
	"settings:checkoutMode": "hosted",
	"settings:stripeSecretKey": "sk_test_x",
	"settings:stripeWebhookSecret": "whsec_x",
};

function freeCart(sessionId: string, overrides: Record<string, unknown> = {}) {
	const zero = { amount: 0, currency: "KES" };
	const cart = ticketCart(sessionId) as unknown as Record<string, unknown>;
	return {
		...cart,
		shippingAddress: undefined,
		items: [
			{
				lineId: "line_free",
				productId: "prod_free",
				quantity: 1,
				title: "Free skin",
				isDigital: true,
				unitPrice: zero,
				lineSubtotal: zero,
			},
		],
		subtotal: zero,
		total: zero,
		...overrides,
	};
}

async function checkout(
	harness: ReturnType<typeof makeRouteContext>,
	cart: Record<string, unknown>,
	address = "203.0.113.7",
) {
	const { ctx } = harness;
	const sessionId = cart.sessionId as string;
	await ctx.kv.set(`cart:${sessionId}`, cart);
	const routeCtx = {
		...ctx,
		request: new Request("http://test/checkout/create-session", {
			method: "POST",
			headers: { Cookie: `dashcommerce_sid=${sessionId}`, "X-Forwarded-For": address },
		}),
		input: {},
	} as unknown as RouteContext;
	const res = (await sandbox.routes["checkout/create-session"].handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("free checkout", () => {
	it("creates the order without a payment and sends the shopper to the thank-you page", async () => {
		const harness = makeRouteContext(settings, async () => {
			throw new Error("A free order must not call the payment provider");
		});
		const res = await checkout(harness, freeCart("sess_free_1"));
		expect(res.status).toBe(200);
		expect(res.body.kind).toBe("redirect");
		expect(res.body.url).toBe(`https://shop.example/thank-you/${res.body.orderDraftId}`);

		const orders = [...harness.getCol("orders").values()] as Array<Record<string, unknown>>;
		expect(orders).toHaveLength(1);
		const order = orders[0] as Record<string, unknown>;
		expect(order.paymentStatus).toBe("paid");
		expect(order.status).toBe("processing");
		expect(order.providerId).toBe("free");
		expect((order.total as { amount: number }).amount).toBe(0);
		expect((order.metadata as { orderDraftId: string }).orderDraftId).toBe(res.body.orderDraftId);
		expect(order.customerEmail).toBe("supporter@example.com");

		expect(harness.getCol("download_grants").size).toBe(1);
		expect(await harness.ctx.kv.get("cart:sess_free_1")).toBeNull();
	});

	it("needs a valid email", async () => {
		const harness = makeRouteContext(settings);
		const res = await checkout(harness, freeCart("sess_free_2", { customerEmail: "nope" }));
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("customer_details_required");
		expect(harness.getCol("orders").size).toBe(0);
	});

	it("needs a shipping address for a free item that ships", async () => {
		const harness = makeRouteContext(settings);
		const cart = freeCart("sess_free_3");
		const items = (cart.items as Array<Record<string, unknown>>).map((l) => ({
			...l,
			isDigital: false,
		}));
		const res = await checkout(harness, { ...cart, items, billingAddress: undefined });
		expect(res.status).toBe(409);
		expect(harness.getCol("orders").size).toBe(0);
	});

	it("limits how many free orders one network can place in an hour", async () => {
		const harness = makeRouteContext(settings);
		const statuses: number[] = [];
		for (let i = 0; i < 12; i++) {
			const cart = freeCart(`sess_rate_${i}`, { customerEmail: `fan${i}@example.com` });
			statuses.push((await checkout(harness, cart)).status);
		}
		expect(statuses.filter((s) => s === 200)).toHaveLength(10);
		expect(statuses.slice(10)).toEqual([429, 429]);
		const other = freeCart("sess_other", { customerEmail: "other@example.com" });
		expect((await checkout(harness, other, "198.51.100.2")).status).toBe(200);
	});

	it("sends one email address at most 3 free orders an hour, whatever the network", async () => {
		const harness = makeRouteContext(settings);
		const statuses: number[] = [];
		for (let i = 0; i < 4; i++) {
			statuses.push(
				(
					await checkout(
						harness,
						freeCart(`sess_mail_${i}`, { customerEmail: `Supporter+${i}@example.com` }),
						`198.51.100.${i}`,
					)
				).status,
			);
		}
		expect(statuses).toEqual([200, 200, 200, 429]);
	});

	it("turns one cart into one order when it is submitted twice at once", async () => {
		const harness = makeRouteContext(settings);
		const cart = freeCart("sess_twice");
		const [a, b] = await Promise.all([checkout(harness, cart), checkout(harness, cart)]);
		expect([a.status, b.status].sort()).toEqual([200, 409]);
		expect(harness.getCol("orders").size).toBe(1);
	});

	it("never turns the same cart into a second order, even after the first one finished", async () => {
		const harness = makeRouteContext(settings);
		const cart = freeCart("sess_again", { updatedAt: "2026-12-17T10:00:00.000Z" });
		expect((await checkout(harness, cart)).status).toBe(200);
		expect((await checkout(harness, cart)).status).toBe(409);
		const changed = { ...cart, updatedAt: "2026-12-17T10:05:00.000Z" };
		expect((await checkout(harness, changed)).status).toBe(200);
		expect(harness.getCol("orders").size).toBe(2);
	});

	it("still charges a cart that costs something", async () => {
		const harness = makeRouteContext(settings, async () =>
			Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/cs_test_1" }),
		);
		const res = await checkout(
			harness,
			ticketCart("sess_paid") as unknown as Record<string, unknown>,
		);
		expect(res.status).toBe(200);
		expect(res.body.url).toBe("https://checkout.stripe.com/c/cs_test_1");
		expect(harness.getCol("orders").size).toBe(0);
	});
});

describe("hosted checkout form for a free cart", () => {
	const form = readFileSync(
		fileURLToPath(new URL("../src/astro/components/HostedCheckoutForm.astro", import.meta.url)),
		"utf8",
	);

	it("renders the email and address fields even when the payment provider collects them", () => {
		expect(form).not.toContain("{!collectsDetails && (");
		expect(form).toContain('<form id="hc-details-form" class="hc-form" novalidate hidden={collectsDetails}>');
	});

	it("shows them and saves them to the cart when the cart is free", () => {
		expect(form).toContain("detailsForm.hidden = false;");
		expect(form).toContain("if ((collectsDetails && !freeOrder && !payOnDelivery) || !detailsForm) return true;");
	});
});
