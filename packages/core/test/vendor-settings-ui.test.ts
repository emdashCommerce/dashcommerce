/**
 * The logic behind the vendor settings page and the admin's shipping rule
 * editor: everything in them that can be checked without a browser.
 */

import { describe, expect, it } from "bun:test";
import { COUNTRY_TABLE } from "../src/astro/countries";
import * as astroUnits from "../src/astro/minor-units";
import {
	COUPON_KINDS,
	type RuleDraft,
	adminSellStatus,
	countriesInOtherRules,
	couponPayload,
	couponState,
	describeCoupon,
	draftsToRules,
	inputToMinor,
	minorToInput,
	payoutCountryOptions,
	payoutView,
	pickToken,
	rulesToDrafts,
	sellStatusLines,
} from "../src/astro/vendor-settings";
import * as money from "../src/money";
import { couponInputError } from "../src/routes/admin-api";
import { parseShippingRules } from "../src/vendors/shipping";

describe("minor units copy shipped with the storefront source", () => {
	it("lists the same currencies as src/money.ts", () => {
		expect([...astroUnits.ZERO_DECIMAL_CURRENCIES].sort()).toEqual(
			[...money.ZERO_DECIMAL_CURRENCIES].sort(),
		);
		expect([...astroUnits.THREE_DECIMAL_CURRENCIES].sort()).toEqual(
			[...money.THREE_DECIMAL_CURRENCIES].sort(),
		);
	});

	it("gives the same factor as src/money.ts", () => {
		const codes = [
			...money.ZERO_DECIMAL_CURRENCIES,
			...money.THREE_DECIMAL_CURRENCIES,
			"USD",
			"KES",
			"eur",
			"jpy",
		];
		for (const code of codes) {
			expect(astroUnits.minorUnitsFactor(code)).toBe(money.minorUnitsFactor(code));
		}
	});
});

describe("the token on load", () => {
	it("takes the token from the fragment, to be stored and stripped", () => {
		expect(pickToken("#token=v1.n.123.abc", null)).toEqual({
			token: "v1.n.123.abc",
			fromHash: true,
		});
	});

	it("prefers a new link over the token kept from an earlier one", () => {
		expect(pickToken("#token=new", "old")).toEqual({ token: "new", fromHash: true });
	});

	it("decodes the token the way the link encodes it", () => {
		const token = "v 1+x.n/2.123.abc";
		expect(pickToken(`#token=${encodeURIComponent(token)}`, null).token).toBe(token);
	});

	it("falls back to the stored token on the way back from Stripe", () => {
		expect(pickToken("", "kept")).toEqual({ token: "kept", fromHash: false });
		expect(pickToken("#section", "kept")).toEqual({ token: "kept", fromHash: false });
		expect(pickToken("#token=", "kept")).toEqual({ token: "kept", fromHash: false });
	});

	it("has no token when neither has one", () => {
		expect(pickToken("", null)).toEqual({ token: null, fromHash: false });
		expect(pickToken("#token=", "")).toEqual({ token: null, fromHash: false });
	});

	it("never reads a token from a query string", () => {
		expect(pickToken("?token=abc", null).token).toBeNull();
	});
});

describe("fees in major units", () => {
	it("two-decimal currency", () => {
		expect(inputToMinor("5.00", "USD")).toBe(500);
		expect(inputToMinor("5", "USD")).toBe(500);
		expect(inputToMinor("5.5", "USD")).toBe(550);
		expect(inputToMinor("0.07", "USD")).toBe(7);
		expect(inputToMinor("4.35", "USD")).toBe(435);
		expect(inputToMinor("1.15", "USD")).toBe(115);
		expect(inputToMinor("0", "USD")).toBe(0);
		expect(minorToInput(500, "USD")).toBe("5.00");
		expect(minorToInput(7, "USD")).toBe("0.07");
	});

	it("zero-decimal currency", () => {
		expect(inputToMinor("500", "JPY")).toBe(500);
		expect(inputToMinor("500.5", "JPY")).toBeNull();
		expect(minorToInput(500, "JPY")).toBe("500");
	});

	it("three-decimal currency", () => {
		expect(inputToMinor("1.5", "KWD")).toBe(1500);
		expect(inputToMinor("1.2345", "KWD")).toBeNull();
		expect(minorToInput(1500, "KWD")).toBe("1.500");
	});

	it("refuses what is not a plain amount, 0 or more", () => {
		for (const bad of ["", " ", "-1", "1,50", "1e3", "abc", "1.234", ".", "5.0.0"]) {
			expect(inputToMinor(bad, "USD")).toBeNull();
		}
		expect(inputToMinor("99999999999999999999", "USD")).toBeNull();
	});

	it("round-trips every amount it shows", () => {
		for (const currency of ["USD", "JPY", "KWD"]) {
			for (const minor of [0, 1, 99, 100, 435, 30000, 123456789]) {
				expect(inputToMinor(minorToInput(minor, currency), currency)).toBe(minor);
			}
		}
	});
});

describe("shipping rules and the form", () => {
	const currencies = ["KES", "USD", "JPY"];
	const rules = [
		{ countries: ["KE", "UG"], fee: { KES: 30000, USD: 250 } },
		{ countries: ["JP"], fee: { JPY: 800 } },
		{ countries: ["US"], fee: { USD: 0 } },
	];

	it("shows one fee input per store currency, empty where the vendor does not ship", () => {
		expect(rulesToDrafts(rules, currencies)).toEqual([
			{ countries: ["KE", "UG"], fees: { KES: "300.00", USD: "2.50", JPY: "" } },
			{ countries: ["JP"], fees: { KES: "", USD: "", JPY: "800" } },
			{ countries: ["US"], fees: { KES: "", USD: "0.00", JPY: "" } },
		]);
	});

	it("round-trips a rule set unchanged, and the server accepts it", () => {
		const back = draftsToRules(rulesToDrafts(rules, currencies), currencies);
		expect(back).toEqual({ rules });
		expect(parseShippingRules("rules" in back ? back.rules : null, currencies)).toEqual({ rules });
	});

	it("an empty list saves as no rules", () => {
		expect(draftsToRules([], currencies)).toEqual({ rules: [] });
	});

	it("leaves out a currency whose fee is empty", () => {
		const drafts: RuleDraft[] = [{ countries: ["KE"], fees: { KES: "300", USD: " ", JPY: "" } }];
		expect(draftsToRules(drafts, currencies)).toEqual({
			rules: [{ countries: ["KE"], fee: { KES: 30000 } }],
		});
	});

	it("drops a fee in a currency the store no longer has, which the server would refuse", () => {
		const drafts = rulesToDrafts([{ countries: ["KE"], fee: { KES: 100, GBP: 500 } }], ["KES"]);
		expect(draftsToRules(drafts, ["KES"])).toEqual({
			rules: [{ countries: ["KE"], fee: { KES: 100 } }],
		});
	});

	it("says which rule is wrong", () => {
		const fees = { KES: "1", USD: "", JPY: "" };
		expect(draftsToRules([{ countries: [], fees }], currencies)).toEqual({
			error: "Rule 1: choose at least one country.",
		});
		expect(
			draftsToRules(
				[
					{ countries: ["KE"], fees },
					{ countries: ["UG"], fees: { KES: "", USD: "", JPY: "" } },
				],
				currencies,
			),
		).toEqual({ error: "Rule 2: enter a fee in at least one currency." });
		expect(
			draftsToRules([{ countries: ["KE"], fees: { KES: "1", USD: "", JPY: "8.5" } }], currencies),
		).toEqual({ error: "Rule 1: the JPY fee must be an amount like 500, 0 or more." });
		expect(
			draftsToRules([{ countries: ["KE"], fees: { KES: "-1", USD: "", JPY: "" } }], currencies),
		).toEqual({ error: "Rule 1: the KES fee must be an amount like 5.00, 0 or more." });
	});

	it("refuses a country used in two rules", () => {
		const fees = { KES: "1", USD: "", JPY: "" };
		expect(
			draftsToRules(
				[
					{ countries: ["KE", "UG"], fees },
					{ countries: ["UG"], fees },
				],
				currencies,
			),
		).toEqual({ error: "Rule 2: UG is already in another rule." });
	});

	it("knows which countries the other rules have taken", () => {
		const drafts = rulesToDrafts(rules, currencies);
		expect([...countriesInOtherRules(drafts, 0)].sort()).toEqual(["JP", "US"]);
		expect([...countriesInOtherRules(drafts, 1)].sort()).toEqual(["KE", "UG", "US"]);
		expect([...countriesInOtherRules([], 0)]).toEqual([]);
	});
});

describe("what a vendor is told about selling", () => {
	it("ready, with shipping rules", () => {
		expect(sellStatusLines(null, true)).toEqual(["You are ready to sell."]);
	});

	it("ready, but physical products need shipping rules", () => {
		const lines = sellStatusLines(null, false);
		expect(lines[0]).toBe("You are ready to sell.");
		expect(lines[1]).toMatch(/Physical products cannot be bought until you add where you ship/);
	});

	it("no payout account", () => {
		expect(sellStatusLines("no_payout_account", true)).toEqual([
			"You cannot sell yet. Set up your payouts below.",
		]);
		expect(sellStatusLines("no_payout_account", false)).toHaveLength(2);
	});

	it("the values this page should never be given still read as not selling", () => {
		expect(sellStatusLines("suspended", true)[0]).toMatch(/paused/);
		expect(sellStatusLines("missing", true)[0]).toMatch(/cannot sell/);
		expect(sellStatusLines("something_new", true)[0]).toMatch(/cannot sell/);
	});

	it("no_shipping_rules is said once", () => {
		expect(sellStatusLines("no_shipping_rules", false)).toHaveLength(2);
	});
});

describe("what the admin's vendor list says", () => {
	const NOTE = "no shipping rules (physical products cannot be bought)";
	it("every sellBlock value", () => {
		expect(adminSellStatus(null, true)).toBe("Selling");
		expect(adminSellStatus(undefined, undefined)).toBe("Selling");
		expect(adminSellStatus("suspended", true)).toBe("Suspended");
		expect(adminSellStatus("no_payout_account", true)).toBe("No payout account");
		expect(adminSellStatus("missing", true)).toBe("Not found");
		expect(adminSellStatus("no_shipping_rules", true)).toBe("Selling");
	});

	it("adds the shipping note when the vendor has no rules", () => {
		expect(adminSellStatus(null, false)).toBe(`Selling, ${NOTE}`);
		expect(adminSellStatus("suspended", false)).toBe(`Suspended, ${NOTE}`);
		expect(adminSellStatus("no_payout_account", false)).toBe(`No payout account, ${NOTE}`);
	});
});

describe("payout country options", () => {
	it("offers the provider's countries, by name", () => {
		expect(payoutCountryOptions(["NG", "KE"])).toEqual([
			{ code: "KE", name: "Kenya" },
			{ code: "NG", name: "Nigeria" },
		]);
	});

	it("keeps a country the table does not name", () => {
		expect(payoutCountryOptions(["ZZ"])).toEqual([{ code: "ZZ", name: "ZZ" }]);
	});

	it("offers every country when the provider cannot say", () => {
		expect(payoutCountryOptions(null)).toEqual([...COUNTRY_TABLE]);
	});

	it("offers none when the provider could not be reached", () => {
		expect(payoutCountryOptions([])).toBeNull();
	});
});

describe("the payouts section", () => {
	const base = { hasPayoutAccount: false, payoutCountry: null, sellBlock: "no_payout_account" };
	it("asks for a country first", () => {
		expect(payoutView(base)).toEqual({ chooseCountry: true, onboarding: null, done: false });
	});

	it("offers onboarding once a country is saved", () => {
		expect(payoutView({ ...base, payoutCountry: "KE" })).toEqual({
			chooseCountry: true,
			onboarding: "Set up payouts",
			done: false,
		});
	});

	it("lets a vendor finish an account that is not active yet", () => {
		expect(payoutView({ ...base, hasPayoutAccount: true, payoutCountry: "KE" })).toEqual({
			chooseCountry: false,
			onboarding: "Continue payout setup",
			done: false,
		});
	});

	it("is done when the account can be paid", () => {
		expect(payoutView({ hasPayoutAccount: true, payoutCountry: "KE", sellBlock: null })).toEqual({
			chooseCountry: false,
			onboarding: null,
			done: true,
		});
	});
});

describe("coupons", () => {
	const currencies = ["USD", "JPY"];
	const draft = {
		code: " save10 ",
		kind: "percent" as const,
		value: "10",
		currency: "USD",
		startsAt: "",
		endsAt: "",
		usageLimit: "",
	};
	const payloadOf = (d: typeof draft | Record<string, unknown>) => {
		const result = couponPayload(d as typeof draft, currencies);
		if ("error" in result) throw new Error(result.error);
		return result.payload;
	};

	it("exposes three kinds, each a discount type the server knows", () => {
		expect(COUPON_KINDS.map((k) => [k.kind, k.discountType])).toEqual([
			["percent", "percent_cart"],
			["fixed", "fixed_cart"],
			["free_shipping", "free_shipping"],
		]);
		for (const { kind } of COUPON_KINDS) {
			expect(couponInputError(payloadOf({ ...draft, kind, value: "5" }))).toBeNull();
		}
	});

	it("a percentage", () => {
		expect(payloadOf(draft)).toEqual({
			code: "save10",
			discountType: "percent_cart",
			discountValue: 10,
		});
		expect(payloadOf({ ...draft, value: "12.5" }).discountValue).toBe(12.5);
	});

	it("a fixed amount is sent in minor units with its currency", () => {
		expect(payloadOf({ ...draft, kind: "fixed", value: "5.00" })).toEqual({
			code: "save10",
			discountType: "fixed_cart",
			discountValue: 500,
			currency: "USD",
		});
		expect(payloadOf({ ...draft, kind: "fixed", value: "500", currency: "JPY" })).toMatchObject({
			discountValue: 500,
			currency: "JPY",
		});
	});

	it("free shipping needs no value", () => {
		expect(payloadOf({ ...draft, kind: "free_shipping", value: "" })).toEqual({
			code: "save10",
			discountType: "free_shipping",
			discountValue: 0,
		});
	});

	it("dates cover the whole first and last day, and a limit is a whole number", () => {
		const payload = payloadOf({
			...draft,
			startsAt: "2026-12-20",
			endsAt: "2026-12-31",
			usageLimit: "25",
		});
		expect(payload).toMatchObject({
			startsAt: "2026-12-20T00:00:00.000Z",
			endsAt: "2026-12-31T23:59:59.999Z",
			usageLimit: 25,
		});
		expect(couponInputError(payload)).toBeNull();
	});

	it("says what is wrong before anything is sent", () => {
		const error = (d: Record<string, unknown>) => {
			const result = couponPayload({ ...draft, ...d } as typeof draft, currencies);
			return "error" in result ? result.error : null;
		};
		expect(error({ code: "  " })).toMatch(/code/i);
		expect(error({ value: "" })).toMatch(/percentage/i);
		expect(error({ value: "0" })).toMatch(/percentage/i);
		expect(error({ value: "101" })).toMatch(/percentage/i);
		expect(error({ kind: "fixed", value: "" })).toMatch(/amount/i);
		expect(error({ kind: "fixed", value: "0" })).toMatch(/amount/i);
		expect(error({ kind: "fixed", value: "5.5", currency: "JPY" })).toMatch(/amount/i);
		expect(error({ kind: "fixed", value: "5", currency: "GBP" })).toMatch(/currency/i);
		expect(error({ startsAt: "2026-12-31", endsAt: "2026-12-01" })).toMatch(/end date/i);
		expect(error({ startsAt: "tomorrow" })).toMatch(/date/i);
		expect(error({ usageLimit: "0" })).toMatch(/limit/i);
		expect(error({ usageLimit: "2.5" })).toMatch(/limit/i);
		expect(error({})).toBeNull();
	});

	it("describes what a coupon does", () => {
		const coupon = { id: "c", code: "X", status: "active" as const, usageCount: 0 };
		expect(describeCoupon({ ...coupon, discountType: "percent_cart", discountValue: 10 })).toBe(
			"10% off your items",
		);
		expect(describeCoupon({ ...coupon, discountType: "percent_product", discountValue: 5 })).toBe(
			"5% off your items",
		);
		expect(
			describeCoupon({
				...coupon,
				discountType: "fixed_cart",
				discountValue: 500,
				currency: "USD",
			}),
		).toBe("5.00 USD off your items");
		expect(
			describeCoupon({
				...coupon,
				discountType: "fixed_cart",
				discountValue: 500,
				currency: "JPY",
			}),
		).toBe("500 JPY off your items");
		expect(describeCoupon({ ...coupon, discountType: "free_shipping", discountValue: 0 })).toBe(
			"Free shipping on your items",
		);
	});

	it("says whether a coupon can be used now", () => {
		const now = Date.parse("2026-12-17T12:00:00Z");
		const coupon = {
			id: "c",
			code: "X",
			discountType: "percent_cart",
			discountValue: 10,
			status: "active" as const,
			usageCount: 3,
		};
		expect(couponState(coupon, now)).toBe("Active");
		expect(couponState({ ...coupon, status: "inactive" }, now)).toBe("Inactive");
		expect(couponState({ ...coupon, endsAt: "2026-12-01T00:00:00Z" }, now)).toBe("Ended");
		expect(couponState({ ...coupon, startsAt: "2027-01-01T00:00:00Z" }, now)).toBe("Not started");
		expect(couponState({ ...coupon, usageLimit: 3 }, now)).toBe("Used up");
		expect(couponState({ ...coupon, usageLimit: 4 }, now)).toBe("Active");
	});
});
