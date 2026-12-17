import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import { money } from "../src/money";
import type { CartState, SellerSplit, Vendor } from "../src/types";
import { computeSellerSplits } from "../src/vendors/seller-splits";

function stubCtx(vendors: Vendor[], kv: Record<string, unknown> = {}) {
	const byId = new Map(vendors.map((v) => [v.id, v]));
	const settings = new Map(Object.entries({ "settings:connectPlatformFeePercent": 10, ...kv }));
	return {
		kv: { get: async (key: string) => settings.get(key) ?? null },
		storage: { vendors: { get: async (id: string) => byId.get(id) ?? null } },
	} as unknown as PluginContext;
}

/** Ready on Stripe Connect and on the split provider `flw`. */
function vendor(id: string, overrides: Partial<Vendor> = {}): Vendor {
	return {
		id,
		name: `Vendor ${id}`,
		email: `${id}@example.com`,
		onboardingStatus: "active",
		platformFeePercent: 0,
		detailsSubmitted: true,
		chargesEnabled: true,
		payoutsEnabled: true,
		stripeAccountId: `acct_${id}`,
		paymentAccounts: {
			flw: { accountReference: `RS_${id}`, status: "active", updatedAt: "2026-01-01T00:00:00Z" },
		},
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

interface CartSpec {
	/** `[line subtotal, vendor id]`; no vendor id is one of the platform's own lines. */
	lines: Array<[number, string?]>;
	/** What the coupons take off each line, by line id (`l1` is the first line). */
	discounts?: Record<string, number>;
	vendorShipping?: Record<string, number>;
	platformShipping?: number;
	tax?: number;
	inclusiveTax?: boolean;
}

const usd = (amount: number) => money("USD", amount);

function cart(spec: CartSpec): CartState {
	const subtotal = spec.lines.reduce((sum, [amount]) => sum + amount, 0);
	const vendorShipping = Object.entries(spec.vendorShipping ?? {});
	const shipping =
		vendorShipping.reduce((sum, [, amount]) => sum + amount, 0) + (spec.platformShipping ?? 0);
	const discounts = Object.entries(spec.discounts ?? {});
	const discount = discounts.reduce((sum, [, amount]) => sum + amount, 0);
	const tax = spec.tax ?? 0;
	return {
		sessionId: "sess",
		currency: "USD",
		items: spec.lines.map(([amount, vendorId], index) => ({
			lineId: `l${index + 1}`,
			productId: `p${index + 1}`,
			quantity: 1,
			unitPrice: usd(amount),
			lineSubtotal: usd(amount),
			title: `Product ${index + 1}`,
			isDigital: false,
			...(vendorId ? { vendorId } : {}),
		})),
		// One coupon per discounted line, owned by that line's seller.
		coupons: discounts.map(([lineId, amount]) => {
			const vendorId = spec.lines[Number(lineId.slice(1)) - 1]?.[1];
			return {
				code: `OFF-${lineId}`,
				discountAmount: usd(amount),
				freeShipping: false,
				...(vendorId ? { vendorId } : {}),
				lineDiscounts: { [lineId]: amount },
			};
		}),
		...(vendorShipping.length > 0
			? {
					vendorShipping: vendorShipping.map(([vendorId, amount]) => ({
						vendorId,
						vendorName: `Vendor ${vendorId}`,
						amount: usd(amount),
					})),
				}
			: {}),
		...(spec.platformShipping !== undefined
			? { shippingMethod: { id: "courier", label: "Courier", amount: usd(spec.platformShipping) } }
			: {}),
		...(spec.inclusiveTax ? { inclusiveTax: { rate: 10 } } : {}),
		taxLines: [],
		subtotal: usd(subtotal),
		discountTotal: usd(discount),
		shippingTotal: usd(shipping),
		taxTotal: usd(tax),
		total: usd(subtotal - discount + shipping + (spec.inclusiveTax ? 0 : tax)),
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

/** `[seller, items, discount, shipping, tax, fee %, platform fee, paid to the vendor]` */
type Row = [string, number, number, number, number, number, number, number];

const rows = (splits: SellerSplit[]): Row[] =>
	splits.map((s) => [
		s.vendorId ?? "platform",
		s.itemsSubtotal.amount,
		s.discount.amount,
		s.shipping.amount,
		s.tax.amount,
		s.platformFeePercent,
		s.platformFee.amount,
		s.vendorAmount.amount,
	]);

/** Rule 6: the sellers add up to the charge, and a vendor's fee and payout to their part of it. */
function expectExact(splits: SellerSplit[], charged: CartState) {
	let sum = 0;
	for (const s of splits) {
		const part = s.itemsSubtotal.amount - s.discount.amount + s.shipping.amount + s.tax.amount;
		sum += part;
		for (const amount of [
			s.itemsSubtotal,
			s.discount,
			s.shipping,
			s.tax,
			s.platformFee,
			s.vendorAmount,
		]) {
			expect(Number.isSafeInteger(amount.amount)).toBe(true);
			expect(amount.amount).toBeGreaterThanOrEqual(0);
			expect(amount.currency).toBe(charged.currency);
		}
		expect(s.platformFee.amount + s.vendorAmount.amount).toBe(s.vendorId ? part : 0);
	}
	expect(sum).toBe(charged.total.amount);
}

const cases: Array<{
	name: string;
	spec: CartSpec;
	vendors?: Vendor[];
	kv?: Record<string, unknown>;
	expected: Row[];
}> = [
	{
		name: "one vendor, no extras",
		spec: { lines: [[10_000, "v1"]] },
		expected: [["v1", 10_000, 0, 0, 0, 10, 1_000, 9_000]],
	},
	{
		name: "one vendor with shipping and exclusive tax: neither carries a fee",
		spec: { lines: [[10_000, "v1"]], vendorShipping: { v1: 500 }, tax: 1_000 },
		expected: [["v1", 10_000, 0, 500, 1_000, 10, 1_000, 10_500]],
	},
	{
		name: "the fee is charged on the discounted price",
		spec: {
			lines: [[10_000, "v1"]],
			discounts: { l1: 1_000 },
			vendorShipping: { v1: 500 },
			tax: 900,
		},
		expected: [["v1", 10_000, 1_000, 500, 900, 10, 900, 9_500]],
	},
	{
		name: "each seller bears the discount recorded on their own lines",
		spec: {
			lines: [
				[10_000, "v1"],
				[5_000, "v2"],
			],
			discounts: { l1: 1_000, l2: 500 },
		},
		expected: [
			["v1", 10_000, 1_000, 0, 0, 10, 900, 8_100],
			["v2", 5_000, 500, 0, 0, 10, 450, 4_050],
		],
	},
	{
		name: "a discount on one seller's line leaves the other seller's row alone",
		spec: {
			lines: [
				[300, "v1"],
				[9_700, "v2"],
			],
			discounts: { l2: 1_000 },
		},
		expected: [
			["v1", 300, 0, 0, 0, 10, 30, 270],
			["v2", 9_700, 1_000, 0, 0, 10, 870, 7_830],
		],
	},
	{
		name: "three lines of 333 from one vendor with 100 off",
		spec: {
			lines: [
				[333, "v1"],
				[333, "v1"],
				[333, "v1"],
			],
			discounts: { l1: 34, l2: 33, l3: 33 },
		},
		// 10% of 899 is 89.9, rounded to the nearest minor unit.
		expected: [["v1", 999, 100, 0, 0, 10, 90, 809]],
	},
	{
		name: "three lines of 333 from three vendors with 34, 33 and 33 off",
		spec: {
			lines: [
				[333, "v1"],
				[333, "v2"],
				[333, "v3"],
			],
			discounts: { l1: 34, l2: 33, l3: 33 },
		},
		expected: [
			["v1", 333, 34, 0, 0, 10, 30, 269],
			["v2", 333, 33, 0, 0, 10, 30, 270],
			["v3", 333, 33, 0, 0, 10, 30, 270],
		],
	},
	{
		name: "two vendors and the platform, with shipping and tax on shipping",
		spec: {
			lines: [[10_000, "v1"], [5_000, "v2"], [2_000]],
			vendorShipping: { v1: 300, v2: 400 },
			platformShipping: 500,
			// 7.5% of 18,200. The shares are 772.5, 405 and 187.5: the odd unit goes to the first.
			tax: 1_365,
		},
		kv: { "settings:taxAppliesToShipping": true },
		expected: [
			["v1", 10_000, 0, 300, 773, 10, 1_000, 10_073],
			["v2", 5_000, 0, 400, 405, 10, 500, 5_305],
			["platform", 2_000, 0, 500, 187, 0, 0, 0],
		],
	},
	{
		name: "tax follows the discounted items only, when shipping is not taxed",
		spec: {
			lines: [
				[10_000, "v1"],
				[10_000, "v2"],
			],
			vendorShipping: { v1: 5_000 },
			tax: 2_000,
		},
		expected: [
			["v1", 10_000, 0, 5_000, 1_000, 10, 1_000, 15_000],
			["v2", 10_000, 0, 0, 1_000, 10, 1_000, 10_000],
		],
	},
	{
		name: "tax × a seller's items passes 2^53, as in a currency with small units",
		spec: {
			lines: [
				[2_000_000_000, "v1"],
				[1_000_000_001, "v2"],
			],
			// 7.5% of 3,000,000,001 is 225,000,000.075; the shares are 150,000,000 and 75,000,000.075.
			tax: 225_000_000,
		},
		expected: [
			["v1", 2_000_000_000, 0, 0, 150_000_000, 10, 200_000_000, 1_950_000_000],
			["v2", 1_000_000_001, 0, 0, 75_000_000, 10, 100_000_000, 975_000_001],
		],
	},
	{
		name: "tax included in the prices adds nothing",
		spec: { lines: [[10_000, "v1"]], vendorShipping: { v1: 500 }, tax: 955, inclusiveTax: true },
		expected: [["v1", 10_000, 0, 500, 0, 10, 1_000, 9_500]],
	},
	{
		name: "no fee at all",
		spec: { lines: [[10_000, "v1"]], vendorShipping: { v1: 500 } },
		kv: { "settings:connectPlatformFeePercent": 0 },
		expected: [["v1", 10_000, 0, 500, 0, 0, 0, 10_500]],
	},
	{
		name: "a vendor's own fee percent replaces the global one",
		spec: {
			lines: [
				[10_000, "v1"],
				[10_000, "v2"],
			],
		},
		vendors: [vendor("v1", { platformFeePercent: 25 }), vendor("v2")],
		expected: [
			["v1", 10_000, 0, 0, 0, 25, 2_500, 7_500],
			["v2", 10_000, 0, 0, 0, 10, 1_000, 9_000],
		],
	},
	{
		name: "a coupon that takes the vendor's items to zero still pays them their shipping",
		spec: { lines: [[10_000, "v1"]], discounts: { l1: 10_000 }, vendorShipping: { v1: 500 } },
		expected: [["v1", 10_000, 10_000, 500, 0, 10, 0, 500]],
	},
	{
		name: "the platform's own lines alone have no fee and no payout",
		spec: { lines: [[10_000]], platformShipping: 500, tax: 1_000 },
		expected: [["platform", 10_000, 0, 500, 1_000, 0, 0, 0]],
	},
];

describe("computeSellerSplits", () => {
	for (const provider of ["stripe", "flw"]) {
		it.each(cases)(`${provider}: $name`, async ({ spec, vendors, kv, expected }) => {
			const ctx = stubCtx(vendors ?? [vendor("v1"), vendor("v2"), vendor("v3")], kv);
			const charged = cart(spec);

			const splits = await computeSellerSplits(ctx, charged, provider);

			expect(rows(splits)).toEqual(expected);
			expectExact(splits, charged);
		});
	}

	it("names the vendor's account with the provider taking the payment", async () => {
		const ctx = stubCtx([
			vendor("v1", {
				paymentAccounts: {
					flw: { accountReference: " RS_v1 ", status: "active", updatedAt: "2026-01-01T00:00:00Z" },
				},
			}),
		]);
		const charged = cart({ lines: [[10_000, "v1"], [2_000]] });

		const onStripe = await computeSellerSplits(ctx, charged, "stripe");
		const onFlw = await computeSellerSplits(ctx, charged, "flw");

		expect(onStripe.map((s) => s.accountReference)).toEqual(["acct_v1", undefined]);
		expect(onFlw.map((s) => s.accountReference)).toEqual(["RS_v1", undefined]);
	});

	const pending = {
		accountReference: "RS_v1",
		status: "pending" as const,
		updatedAt: "2026-01-01T00:00:00Z",
	};
	const refusals: Array<[string, string, Vendor[], CartSpec, RegExp]> = [
		["a vendor who no longer exists", "flw", [], { lines: [[10_000, "ghost"]] }, /ghost/],
		[
			"a vendor with no Stripe account",
			"stripe",
			[vendor("v1", { stripeAccountId: undefined })],
			{ lines: [[10_000, "v1"]] },
			/has no Stripe account/,
		],
		[
			"a vendor Stripe will not take charges for",
			"stripe",
			[vendor("v1", { chargesEnabled: false })],
			{ lines: [[10_000, "v1"]] },
			/cannot accept charges/,
		],
		[
			"a vendor with no account at the provider",
			"flw",
			[vendor("v1", { paymentAccounts: {} })],
			{ lines: [[10_000, "v1"]] },
			/has no flw payout account/,
		],
		[
			"an account that is not active",
			"flw",
			[vendor("v1", { paymentAccounts: { flw: pending } })],
			{ lines: [[10_000, "v1"]] },
			/is pending, not active/,
		],
		[
			"an account that settles in another currency",
			"flw",
			[
				vendor("v1", {
					paymentAccounts: { flw: { ...pending, status: "active", currency: "NGN" } },
				}),
			],
			{ lines: [[10_000, "v1"]] },
			/settles in NGN, but the cart is in USD/,
		],
		[
			"a fee that leaves the vendor nothing",
			"flw",
			[vendor("v1", { platformFeePercent: 100 })],
			{ lines: [[10_000, "v1"]] },
			/share must be positive/,
		],
		[
			"a fee that leaves a Stripe vendor nothing",
			"stripe",
			[vendor("v1", { platformFeePercent: 100 })],
			{ lines: [[10_000, "v1"]] },
			/share must be positive/,
		],
		[
			"a coupon that leaves a vendor nothing",
			"flw",
			[vendor("v1")],
			{
				lines: [[10_000, "v1"], [2_000]],
				discounts: { l1: 10_000, l2: 2_000 },
				platformShipping: 500,
			},
			/share must be positive/,
		],
		[
			"a fee percent over 100",
			"flw",
			[vendor("v1", { platformFeePercent: 150 })],
			{ lines: [[10_000, "v1"]] },
			/invalid platform fee/,
		],
		[
			"a discount larger than the seller's items",
			"flw",
			[vendor("v1")],
			{ lines: [[10_000, "v1"]], discounts: { l1: 10_001 }, vendorShipping: { v1: 500 } },
			/discounts are larger/,
		],
		[
			"a discount larger than the platform's own items, even when the cart could cover it",
			"flw",
			[vendor("v1")],
			{ lines: [[10_000, "v1"], [2_000]], discounts: { l2: 2_001 } },
			/discounts are larger/,
		],
		[
			"shipping charged for a seller with no lines in the cart",
			"flw",
			[vendor("v1")],
			{ lines: [[10_000, "v1"]], vendorShipping: { v2: 500 } },
			/do not add up/,
		],
	];

	it.each(refusals)("refuses %s", async (_what, provider, vendors, spec, message) => {
		await expect(computeSellerSplits(stubCtx(vendors), cart(spec), provider)).rejects.toThrow(
			message,
		);
	});

	it("refuses tax it cannot place on any seller", async () => {
		const charged = cart({
			lines: [[10_000, "v1"]],
			discounts: { l1: 10_000 },
			vendorShipping: { v1: 500 },
			tax: 50,
		});

		await expect(computeSellerSplits(stubCtx([vendor("v1")]), charged, "flw")).rejects.toThrow(
			/tax/i,
		);
	});

	describe("a coupon whose discount is not placed exactly on its owner's lines", () => {
		const twoSellers = (): CartState =>
			cart({
				lines: [
					[10_000, "v1"],
					[10_000, "v2"],
				],
				discounts: { l1: 1_000 },
			});
		const refuses = (charged: CartState, message: RegExp) =>
			expect(
				computeSellerSplits(stubCtx([vendor("v1"), vendor("v2")]), charged, "flw"),
			).rejects.toThrow(message);

		it("is refused when it records no amount per line", async () => {
			const charged = twoSellers();
			delete charged.coupons[0]!.lineDiscounts;

			await refuses(charged, /OFF-l1.*do not add up/);
		});

		it("is refused when its lines do not add up to its discount", async () => {
			const charged = twoSellers();
			charged.coupons[0]!.lineDiscounts = { l1: 999 };

			await refuses(charged, /OFF-l1.*do not add up/);
		});

		it("is refused when it names a line that is not in the cart", async () => {
			const charged = twoSellers();
			charged.coupons[0]!.lineDiscounts = { gone: 1_000 };

			await refuses(charged, /OFF-l1.*not in the cart/);
		});

		it("is refused when it discounts another seller's line", async () => {
			const charged = twoSellers();
			charged.coupons[0]!.lineDiscounts = { l2: 1_000 };

			await refuses(charged, /OFF-l1.*another seller/);
		});

		it("is refused when the platform's coupon discounts a vendor's line", async () => {
			const charged = twoSellers();
			delete charged.coupons[0]!.vendorId;

			await refuses(charged, /OFF-l1.*another seller/);
		});

		it("is refused when an amount is not a whole number of minor units, 0 or more", async () => {
			for (const amount of [0.5, -1]) {
				const charged = twoSellers();
				charged.coupons[0]!.discountAmount = { currency: "USD", amount };
				charged.coupons[0]!.lineDiscounts = { l1: amount };

				await refuses(charged, /OFF-l1.*whole number/);
			}
		});
	});

	it("refuses a line priced in another currency", async () => {
		const charged = cart({ lines: [[10_000, "v1"]] });
		charged.items[0]!.lineSubtotal = money("KES", 10_000);

		await expect(computeSellerSplits(stubCtx([vendor("v1")]), charged, "flw")).rejects.toThrow(
			/is not in USD/,
		);
	});
});
