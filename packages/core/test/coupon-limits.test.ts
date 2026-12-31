/**
 * "Limit per customer" and "exclude sale items", through the routes a shopper
 * uses: the code often goes in before the email, so checkout has to look again.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { resolveDiscount, validateCoupon } from "../src/coupons/validate";
import { money, zero } from "../src/money";
import { resetPaymentProviders } from "../src/payment-provider";
import { isOnSale } from "../src/products/pricing";
import sandbox from "../src/sandbox-entry";
import type { CartLineItem, CartState, Coupon } from "../src/types";
import { makeRouteContext } from "./helpers/route-harness";

const usd = (amount: number) => money("USD", amount);
const address = {
	firstName: "A",
	lastName: "B",
	line1: "1 Main St",
	city: "Springfield",
	region: "",
	postalCode: "",
	country: "US",
};

const PRODUCTS: Record<string, { amount: number; compareAtAmount?: number }> = {
	full: { amount: 10_000 },
	sale: { amount: 4_000, compareAtAmount: 5_000 },
};

function coupon(overrides: Partial<Coupon> = {}): Coupon {
	return {
		id: "c1",
		code: "SAVE10",
		discountType: "percent_cart",
		discountValue: 10,
		status: "active",
		excludeSaleItems: false,
		usageCount: 0,
		individualUse: false,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

/** `usedBy`: addresses that have already used the coupon once. */
async function shop(definition: Coupon, usedBy: string[] = []) {
	let intents = 0;
	const { ctx } = makeRouteContext(
		{
			"settings:paymentProvider": "stripe",
			"settings:checkoutMode": "embedded",
			"settings:stripeSecretKey": "sk_test_x",
		},
		async (url, init) => {
			if (!url.includes("/v1/payment_intents")) throw new Error(`Unexpected request: ${url}`);
			intents += 1;
			const params = new URLSearchParams(String(init?.body ?? ""));
			return Response.json({
				id: `pi_${intents}`,
				client_secret: `pi_${intents}_secret`,
				amount: Number(params.get("amount")),
				currency: params.get("currency"),
				status: "requires_payment_method",
			});
		},
	);
	(ctx as unknown as { content: unknown }).content = {
		async get(collection: string, id: string) {
			const price = collection === "products" ? PRODUCTS[id] : undefined;
			if (!price) return null;
			return {
				id,
				status: "published",
				data: { title: id, type: "simple", prices: { USD: price }, is_virtual: true },
			};
		},
	};
	const storage = ctx.storage as unknown as Record<
		string,
		{ put(id: string, value: unknown): Promise<void> }
	>;
	await storage.coupons?.put(definition.id, definition);
	for (const [i, email] of usedBy.entries()) {
		await storage.customers?.put(`cus_${i}`, { id: `cus_${i}`, email });
		await storage.coupon_usage?.put(`use_${i}`, {
			id: `use_${i}`,
			dedupKey: `${definition.code}:ord_${i}`,
			couponCode: definition.code,
			customerId: `cus_${i}`,
			orderId: `ord_${i}`,
		});
	}

	async function call(route: string, input: Record<string, unknown>) {
		const routeCtx = {
			...ctx,
			request: new Request(`http://test/${route}`, {
				method: "POST",
				headers: { Cookie: "dashcommerce_sid=sess" },
			}),
			input,
		} as unknown as RouteContext;
		const handler = (
			sandbox.routes as unknown as Record<
				string,
				{ handler(routeCtx: RouteContext, ctx: unknown): Promise<Response> }
			>
		)[route]?.handler;
		if (!handler) throw new Error(`No route ${route}`);
		const res = await handler(routeCtx, ctx);
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}
	const cart = async () => (await ctx.kv.get("cart:sess")) as CartState;

	return {
		cart,
		intentsMade: () => intents,
		add: async (productId: string, quantity = 1) => {
			await call("cart/items", { productId, quantity });
			// The address step, without the email.
			await ctx.kv.set("cart:sess", {
				...(await cart()),
				billingAddress: address,
				shippingAddress: address,
			});
		},
		/** The email step. */
		giveEmail: async (customerEmail: string) =>
			ctx.kv.set("cart:sess", { ...(await cart()), customerEmail }),
		applyCode: () => call("cart/coupon", { code: definition.code }),
		pay: (customerEmail: string) => call("checkout/create-intent", { customerEmail }),
	};
}

afterEach(() => resetPaymentProviders());

describe("a coupon with a limit per customer", () => {
	const once = coupon({ usageLimitPerCustomer: 1 });

	it("is taken off at checkout for an address that has used it, before anything is charged", async () => {
		const { add, applyCode, pay, cart, intentsMade } = await shop(once, ["buyer@example.com"]);
		await add("full");
		expect((await applyCode()).status).toBe(200);
		expect((await cart()).total).toEqual(usd(9_000));

		// Orders keep the address in lower case.
		const first = await pay("Buyer@Example.com");
		expect(first.status).toBe(409);
		expect(first.body.code).toBe("cart_totals_changed");
		expect(intentsMade()).toBe(0);
		expect((await cart()).coupons).toEqual([]);
		expect((await cart()).total).toEqual(usd(10_000));

		const second = await pay("Buyer@Example.com");
		expect(second.status).toBe(200);
		expect(second.body.total).toEqual(usd(10_000));
	});

	it("is refused at once when the cart already has that address", async () => {
		const { add, giveEmail, applyCode, cart } = await shop(once, ["buyer@example.com"]);
		await add("full");
		await giveEmail("Buyer@Example.com");
		const refused = await applyCode();
		expect(refused.status).toBe(409);
		expect(JSON.stringify(refused.body)).toContain("already used this coupon");
		expect((await cart()).coupons).toEqual([]);
	});

	it("holds for somebody else, and for a customer below the limit", async () => {
		for (const [definition, email] of [
			[once, "other@example.com"],
			[coupon({ usageLimitPerCustomer: 2 }), "buyer@example.com"],
		] as const) {
			const { add, applyCode, pay } = await shop(definition, ["buyer@example.com"]);
			await add("full");
			await applyCode();
			const paid = await pay(email);
			expect(paid.status).toBe(200);
			expect(paid.body.total).toEqual(usd(9_000));
		}
	});

	it("doesn't limit a coupon without one", async () => {
		const { add, applyCode, pay } = await shop(coupon(), ["buyer@example.com"]);
		await add("full");
		await applyCode();
		expect((await pay("buyer@example.com")).body.total).toEqual(usd(9_000));
	});
});

describe("a coupon that leaves out sale items", () => {
	const fullPriceOnly = coupon({ excludeSaleItems: true });

	it("discounts only what is at full price, up to the payment", async () => {
		const { add, applyCode, pay } = await shop(fullPriceOnly);
		await add("full");
		await add("sale", 2);
		const applied = (await applyCode()).body as { cart?: CartState } & CartState;
		const cart = applied.cart ?? applied;
		expect(cart.discountTotal).toEqual(usd(1_000));
		const paid = await pay("buyer@example.com");
		expect(paid.status).toBe(200);
		expect(paid.body.total).toEqual(usd(17_000));
	});

	it("is refused when everything is on sale", async () => {
		const { add, applyCode } = await shop(fullPriceOnly);
		await add("sale");
		const refused = await applyCode();
		expect(refused.status).toBe(409);
		expect(JSON.stringify(refused.body)).toContain("items on sale");
	});

	it("still discounts sale items when it isn't set to leave them out", async () => {
		const { add, applyCode, cart } = await shop(coupon());
		await add("sale");
		await applyCode();
		expect((await cart()).discountTotal).toEqual(usd(400));
	});

	const line = (lineId: string, amount: number, onSale = false): CartLineItem => ({
		lineId,
		productId: lineId,
		quantity: 1,
		unitPrice: usd(amount),
		lineSubtotal: usd(amount),
		title: lineId,
		isDigital: true,
		...(onSale ? { onSale } : {}),
	});
	const cartOf = (items: CartLineItem[]) =>
		({
			currency: "USD",
			items,
			coupons: [],
			subtotal: usd(items.reduce((sum, item) => sum + item.lineSubtotal.amount, 0)),
			discountTotal: zero("USD"),
		}) as unknown as CartState;

	it("caps a fixed amount at the full-price lines, for every kind of coupon", () => {
		const cart = cartOf([line("a", 300), line("b", 5_000, true)]);
		for (const discountType of ["fixed_cart", "fixed_product"] as const) {
			const applied = resolveDiscount(
				coupon({ excludeSaleItems: true, discountType, discountValue: 1_000, currency: "USD" }),
				cart,
			);
			expect(applied.discountAmount).toEqual(usd(300));
			expect(applied.lineDiscounts).toEqual({ a: 300 });
		}
		expect(
			resolveDiscount(coupon({ excludeSaleItems: true, discountType: "percent_product" }), cart)
				.discountAmount,
		).toEqual(usd(30));
	});

	it("needs a full-price item among the products it is for", () => {
		const cart = cartOf([line("a", 300), line("b", 5_000, true)]);
		const forSaleItem = coupon({ excludeSaleItems: true, includedProductIds: ["b"] });
		expect(validateCoupon(forSaleItem, { cart }).ok).toBe(false);
		expect(validateCoupon({ ...forSaleItem, excludeSaleItems: false }, { cart }).ok).toBe(true);
	});

	it("measures the minimum order on the whole cart, and takes an empty one", () => {
		const cart = cartOf([line("a", 300), line("b", 5_000, true)]);
		const minimum = coupon({ excludeSaleItems: true, minAmount: usd(5_000) });
		expect(validateCoupon(minimum, { cart }).ok).toBe(true);
		expect(validateCoupon(coupon({ excludeSaleItems: true }), { cart: cartOf([]) }).ok).toBe(true);
	});

	it("counts as a sale only a price below the compare-at one", () => {
		expect(isOnSale({ unit: usd(4_000), compareAt: usd(5_000) })).toBe(true);
		expect(isOnSale({ unit: usd(5_000), compareAt: usd(5_000) })).toBe(false);
		expect(isOnSale({ unit: usd(5_000) })).toBe(false);
	});
});
