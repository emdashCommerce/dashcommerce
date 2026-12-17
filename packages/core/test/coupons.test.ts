import { describe, expect, it } from "bun:test";
import { reapplyCoupons } from "../src/coupons/refresh";
import { resolveDiscount, validateCoupon } from "../src/coupons/validate";
import { CurrencyMismatchError, money, zero } from "../src/money";
import type { CartLineItem, CartState, Coupon } from "../src/types";

function line(productId: string, qty: number, unit: number): CartLineItem {
	return {
		lineId: `l-${productId}`,
		productId,
		quantity: qty,
		unitPrice: money("USD", unit),
		lineSubtotal: money("USD", unit * qty),
		title: productId,
		isDigital: false,
	};
}

function cartWithItems(items: CartLineItem[]): CartState {
	const subtotalAmount = items.reduce((s, i) => s + i.lineSubtotal.amount, 0);
	return {
		sessionId: "sess",
		currency: "USD",
		items,
		coupons: [],
		taxLines: [],
		subtotal: money("USD", subtotalAmount),
		discountTotal: zero("USD"),
		shippingTotal: zero("USD"),
		taxTotal: zero("USD"),
		total: money("USD", subtotalAmount),
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

function baseCoupon(overrides: Partial<Coupon> = {}): Coupon {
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

describe("validateCoupon", () => {
	it("rejects inactive coupons", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const result = validateCoupon(baseCoupon({ status: "inactive" }), { cart });
		expect(result.ok).toBe(false);
	});

	it("rejects expired coupons", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const result = validateCoupon(
			baseCoupon({ endsAt: "2000-01-01T00:00:00Z" }),
			{ cart },
		);
		expect(result.ok).toBe(false);
	});

	it("rejects below-minimum subtotal", () => {
		const cart = cartWithItems([line("a", 1, 500)]);
		const result = validateCoupon(
			baseCoupon({ minAmount: money("USD", 1_000) }),
			{ cart },
		);
		expect(result.ok).toBe(false);
	});

	it("rejects usage-limit-reached coupons", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const result = validateCoupon(
			baseCoupon({ usageLimit: 5, usageCount: 5 }),
			{ cart },
		);
		expect(result.ok).toBe(false);
	});

	it("rejects per-customer usage limit", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const result = validateCoupon(
			baseCoupon({ usageLimitPerCustomer: 1 }),
			{ cart, usageByCustomer: 1 },
		);
		expect(result.ok).toBe(false);
	});

	it("rejects individual-use coupons when cart already has coupons", () => {
		const cart = {
			...cartWithItems([line("a", 1, 10_000)]),
			coupons: [
				{ code: "OTHER", discountAmount: money("USD", 100), freeShipping: false },
			],
		};
		const result = validateCoupon(baseCoupon({ individualUse: true }), { cart });
		expect(result.ok).toBe(false);
	});

	it("rejects when product filter matches none of the cart lines", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const result = validateCoupon(
			baseCoupon({ includedProductIds: ["nonexistent"] }),
			{ cart },
		);
		expect(result.ok).toBe(false);
	});

	it("passes for a basic active percent-cart coupon", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const result = validateCoupon(baseCoupon(), { cart });
		expect(result.ok).toBe(true);
	});
});

describe("resolveDiscount", () => {
	it("percent_cart: applies percent of full subtotal", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const applied = resolveDiscount(
			baseCoupon({ discountType: "percent_cart", discountValue: 15 }),
			cart,
		);
		expect(applied.discountAmount.amount).toBe(1_500);
		expect(applied.freeShipping).toBe(false);
	});

	it("fixed_cart: caps discount at subtotal", () => {
		const cart = cartWithItems([line("a", 1, 500)]);
		const applied = resolveDiscount(
			baseCoupon({
				discountType: "fixed_cart",
				discountValue: 1_000,
				currency: "USD",
			}),
			cart,
		);
		expect(applied.discountAmount.amount).toBe(500);
	});

	it("fixed_cart: rejects on currency mismatch", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		expect(() =>
			resolveDiscount(
				baseCoupon({
					discountType: "fixed_cart",
					discountValue: 1_000,
					currency: "EUR",
				}),
				cart,
			),
		).toThrow(CurrencyMismatchError);
	});

	it("percent_product: limited to eligible items", () => {
		const cart = cartWithItems([line("a", 1, 10_000), line("b", 1, 5_000)]);
		const applied = resolveDiscount(
			baseCoupon({
				discountType: "percent_product",
				discountValue: 10,
				includedProductIds: ["a"],
			}),
			cart,
		);
		expect(applied.discountAmount.amount).toBe(1_000); // 10% of 10_000, not 15_000
	});

	it("free_shipping: flags shipping bypass, zero discount amount", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const applied = resolveDiscount(
			baseCoupon({ discountType: "free_shipping", discountValue: 0 }),
			cart,
		);
		expect(applied.discountAmount.amount).toBe(0);
		expect(applied.freeShipping).toBe(true);
	});
});

describe("what a coupon takes off each line", () => {
	const sumOf = (lineDiscounts: Record<string, number> | undefined) =>
		Object.values(lineDiscounts ?? {}).reduce((sum, amount) => sum + amount, 0);

	it("percent_cart: every line, adding up to the discount", () => {
		const cart = cartWithItems([line("a", 1, 10_000), line("b", 1, 5_000)]);
		const applied = resolveDiscount(baseCoupon({ discountValue: 10 }), cart);
		expect(applied.lineDiscounts).toEqual({ "l-a": 1_000, "l-b": 500 });
	});

	it("fixed_cart: divided by largest remainder, the odd unit to the earliest line", () => {
		const cart = cartWithItems([line("a", 1, 333), line("b", 1, 333), line("c", 1, 333)]);
		const applied = resolveDiscount(
			baseCoupon({ discountType: "fixed_cart", discountValue: 100, currency: "USD" }),
			cart,
		);
		expect(applied.lineDiscounts).toEqual({ "l-a": 34, "l-b": 33, "l-c": 33 });
		expect(sumOf(applied.lineDiscounts)).toBe(applied.discountAmount.amount);
	});

	it("percent rounding still adds up exactly", () => {
		const cart = cartWithItems([line("a", 1, 333), line("b", 1, 334), line("c", 1, 338)]);
		const applied = resolveDiscount(baseCoupon({ discountValue: 33 }), cart);
		// 33% of 1,005 is 331.65, rounded to 332.
		expect(applied.discountAmount.amount).toBe(332);
		expect(applied.lineDiscounts).toEqual({ "l-a": 110, "l-b": 110, "l-c": 112 });
	});

	it("a product coupon: only the lines it is for", () => {
		const cart = cartWithItems([line("a", 1, 10_000), line("b", 1, 5_000), line("c", 1, 2_000)]);
		const applied = resolveDiscount(
			baseCoupon({
				discountType: "fixed_product",
				discountValue: 600,
				currency: "USD",
				excludedProductIds: ["b"],
			}),
			cart,
		);
		expect(applied.lineDiscounts).toEqual({ "l-a": 500, "l-c": 100 });
	});

	it("divides exactly when amount × line price passes 2^53, as in a currency with small units", () => {
		// 20,000,000.00 and 10,000,000.00.
		const cart = cartWithItems([line("a", 1, 2_000_000_000), line("b", 1, 1_000_000_001)]);
		const applied = resolveDiscount(baseCoupon({ discountValue: 50 }), cart);
		expect(applied.discountAmount.amount).toBe(1_500_000_001);
		expect(applied.lineDiscounts).toEqual({ "l-a": 1_000_000_000, "l-b": 500_000_001 });
	});

	it("free_shipping: none", () => {
		const cart = cartWithItems([line("a", 1, 10_000)]);
		const applied = resolveDiscount(baseCoupon({ discountType: "free_shipping" }), cart);
		expect(applied.lineDiscounts).toEqual({});
	});
});

describe("a coupon's owner on a marketplace", () => {
	const of = (vendorId: string | undefined, item: CartLineItem): CartLineItem =>
		vendorId ? { ...item, vendorId } : item;
	/** 100.00 from v1, 50.00 from v2 and 20.00 of the platform's own. */
	const mixed = () =>
		cartWithItems([
			of("v1", line("a", 1, 10_000)),
			of("v2", line("b", 1, 5_000)),
			of(undefined, line("c", 1, 2_000)),
		]);

	it("a vendor's percent coupon is a percent of that vendor's lines", () => {
		const applied = resolveDiscount(baseCoupon({ vendorId: "v2" }), mixed(), undefined, true);
		expect(applied).toEqual({
			code: "SAVE10",
			discountAmount: money("USD", 500),
			freeShipping: false,
			vendorId: "v2",
			lineDiscounts: { "l-b": 500 },
		});
	});

	it("the platform's percent coupon is a percent of the platform's own lines", () => {
		const applied = resolveDiscount(baseCoupon(), mixed(), undefined, true);
		expect(applied).toEqual({
			code: "SAVE10",
			discountAmount: money("USD", 200),
			freeShipping: false,
			lineDiscounts: { "l-c": 200 },
		});
	});

	it("a fixed coupon larger than its owner's lines stops at those lines", () => {
		const applied = resolveDiscount(
			baseCoupon({ vendorId: "v2", discountType: "fixed_cart", discountValue: 9_000, currency: "USD" }),
			mixed(),
			undefined,
			true,
		);
		expect(applied.discountAmount.amount).toBe(5_000);
		expect(applied.lineDiscounts).toEqual({ "l-b": 5_000 });
	});

	it("a product coupon reaches only its owner's lines, whatever products it lists", () => {
		const applied = resolveDiscount(
			baseCoupon({
				vendorId: "v1",
				discountType: "percent_product",
				includedProductIds: ["a", "b", "c"],
			}),
			mixed(),
			undefined,
			true,
		);
		expect(applied.lineDiscounts).toEqual({ "l-a": 1_000 });
	});

	it("is refused when the cart has none of its owner's lines", () => {
		const cart = cartWithItems([of("v2", line("b", 1, 5_000))]);
		for (const coupon of [baseCoupon({ vendorId: "v1" }), baseCoupon()]) {
			expect(validateCoupon(coupon, { cart, marketplace: true })).toEqual({
				ok: false,
				reason: "Coupon does not apply to any item in cart.",
			});
		}
	});

	it("is still taken by an empty cart, for nothing, as any coupon is", () => {
		const cart = cartWithItems([]);
		const coupon = baseCoupon({ vendorId: "v1" });

		expect(validateCoupon(coupon, { cart, marketplace: true }).ok).toBe(true);
		expect(resolveDiscount(coupon, cart, undefined, true)).toEqual({
			code: "SAVE10",
			discountAmount: zero("USD"),
			freeShipping: false,
			vendorId: "v1",
			lineDiscounts: {},
		});
	});

	it("measures the minimum and maximum against its owner's lines", () => {
		const cart = mixed();
		const min = baseCoupon({ vendorId: "v2", minAmount: money("USD", 6_000) });
		const max = baseCoupon({ vendorId: "v2", maxAmount: money("USD", 6_000) });

		// The whole cart is 170.00; v2's lines are 50.00.
		expect(validateCoupon(min, { cart, marketplace: true }).ok).toBe(false);
		expect(validateCoupon(max, { cart, marketplace: true }).ok).toBe(true);
		// The store's own coupon, where there is no marketplace, sees the whole cart.
		expect(validateCoupon({ ...min, vendorId: undefined }, { cart }).ok).toBe(true);
		expect(validateCoupon({ ...max, vendorId: undefined }, { cart }).ok).toBe(false);
	});

	it("only matches a product filter against its owner's lines", () => {
		const coupon = baseCoupon({ vendorId: "v1", includedProductIds: ["b"] });
		expect(validateCoupon(coupon, { cart: mixed(), marketplace: true }).ok).toBe(false);
	});

	it("is refused where there is no marketplace, even on its owner's lines", () => {
		const coupon = baseCoupon({ vendorId: "v2" });

		expect(validateCoupon(coupon, { cart: mixed() }).ok).toBe(false);
		expect(reapplyCoupons([coupon], mixed())).toEqual([]);
	});

	it("never reaches past its owner's lines, whatever the caller says about the store", () => {
		const applied = resolveDiscount(baseCoupon({ vendorId: "v2" }), mixed());

		expect(applied.vendorId).toBe("v2");
		expect(applied.discountAmount.amount).toBeLessThan(1_700);
		expect(Object.values(applied.lineDiscounts ?? {}).reduce((a, b) => a + b, 0)).toBe(
			applied.discountAmount.amount,
		);
	});
});
