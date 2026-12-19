/**
 * The order page says why a paid order is on hold, from the flags
 * `orders/create.ts` records: a payment that doesn't match the order, and
 * stock that ran out before the payment arrived.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HoldReasonsNotice, holdReasons } from "../src/admin/pages/OrderDetailPage";
import type { Order } from "../src/types";

type Held = Pick<Order, "status" | "metadata">;

const held = (metadata: Record<string, unknown>, status: Order["status"] = "on-hold"): Held => ({
	status,
	metadata,
});

// As create.ts stores them: amounts in minor units of their own currency.
const amountMismatch = {
	paymentAmountMismatch: true,
	paymentCurrencyMismatch: false,
	expectedAmount: 150000,
	receivedAmount: 100000,
	expectedCurrency: "KES",
	receivedCurrency: "KES",
};
const currencyMismatch = {
	paymentAmountMismatch: false,
	paymentCurrencyMismatch: true,
	expectedAmount: 5000,
	receivedAmount: 5000,
	expectedCurrency: "USD",
	receivedCurrency: "KES",
};

const notice = (order: Held) => renderToStaticMarkup(<HoldReasonsNotice order={order} />);

describe("holdReasons", () => {
	it("gives the amounts of a mismatched payment in the order's currency", () => {
		expect(holdReasons(held(amountMismatch))).toEqual([
			{
				kind: "amount",
				expected: { amount: 150000, currency: "KES" },
				received: { amount: 100000, currency: "KES" },
			},
		]);
	});

	it("gives a payment in another currency", () => {
		expect(holdReasons(held(currencyMismatch))).toEqual([
			{ kind: "currency", expectedCurrency: "USD", receivedCurrency: "KES" },
		]);
	});

	it("puts the amount received in the payment's own currency when both differ", () => {
		const reasons = holdReasons(
			held({ ...currencyMismatch, paymentAmountMismatch: true, receivedAmount: 640000 }),
		);
		expect(reasons).toEqual([
			{
				kind: "amount",
				expected: { amount: 5000, currency: "USD" },
				received: { amount: 640000, currency: "KES" },
			},
			{ kind: "currency", expectedCurrency: "USD", receivedCurrency: "KES" },
		]);
	});

	it("gives stock that ran out", () => {
		expect(holdReasons(held({ stockOversold: true }))).toEqual([{ kind: "oversold" }]);
	});

	it("gives one entry per recorded reason", () => {
		const kinds = holdReasons(held({ ...amountMismatch, stockOversold: true })).map((r) => r.kind);
		expect(kinds).toEqual(["amount", "oversold"]);
	});

	it("is empty for an order held by hand", () => {
		expect(holdReasons(held({}))).toEqual([]);
		expect(holdReasons({ status: "on-hold" })).toEqual([]);
	});

	it("is empty once the order has left on-hold, even with the old flags", () => {
		expect(holdReasons(held({ ...amountMismatch, stockOversold: true }, "processing"))).toEqual([]);
	});

	it("keeps a flagged reason when some stored values are missing", () => {
		const { receivedAmount: _r, ...noReceived } = amountMismatch;
		expect(holdReasons(held(noReceived))).toEqual([
			{ kind: "amount", expected: { amount: 150000, currency: "KES" }, received: null },
		]);
		expect(holdReasons(held({ ...amountMismatch, expectedAmount: "150000" }))).toEqual([
			{ kind: "amount", expected: null, received: { amount: 100000, currency: "KES" } },
		]);
		// The provider sent no currency: create.ts stores an empty string.
		expect(holdReasons(held({ ...currencyMismatch, receivedCurrency: "" }))).toEqual([
			{ kind: "currency", expectedCurrency: "USD", receivedCurrency: null },
		]);
		expect(
			holdReasons(held({ ...currencyMismatch, paymentAmountMismatch: true, receivedCurrency: "" })),
		).toEqual([
			{ kind: "amount", expected: { amount: 5000, currency: "USD" }, received: null },
			{ kind: "currency", expectedCurrency: "USD", receivedCurrency: null },
		]);
		// No usable order currency either: one general line, not two.
		expect(
			holdReasons(
				held({
					paymentAmountMismatch: true,
					paymentCurrencyMismatch: true,
					expectedCurrency: "",
					receivedCurrency: "",
				}),
			),
		).toEqual([{ kind: "amount", expected: null, received: null }]);
		expect(holdReasons(held({ paymentCurrencyMismatch: true }))).toEqual([
			{ kind: "amount", expected: null, received: null },
		]);
	});
});

describe("hold reasons notice", () => {
	it("shows the amount line with both amounts", () => {
		const html = notice(held(amountMismatch));
		expect(html).toContain("Why this order is on hold");
		expect(html).toMatch(/The payment received \(<span>KES\s?1,000\.00<\/span>\)/);
		expect(html).toMatch(/match the\s+order total \(<span>KES\s?1,500\.00<\/span>\)/);
		expect(html).toContain("Check the payment with your provider before releasing this order.");
		expect(html).not.toContain("undefined");
	});

	it("shows the currency line", () => {
		const html = notice(held(currencyMismatch));
		expect(html).toContain("The payment was made in KES, but the order is in USD.");
	});

	it("shows the stock line", () => {
		const html = notice(held({ stockOversold: true }));
		expect(html).toContain(
			"Stock ran out before this payment arrived, so some or all of this order&#x27;s stock wasn&#x27;t taken. Add stock and set the order to Processing, or refund it.",
		);
	});

	it("shows a line without the figures it can't give", () => {
		const noCurrency = notice(
			held({ ...currencyMismatch, paymentAmountMismatch: true, receivedCurrency: "" }),
		);
		expect(noCurrency).toMatch(
			/The payment received doesn&#x27;t match the order total \(<span>[^<]*50\.00<\/span>\)\. Check the payment with your provider before releasing this order\./,
		);
		expect(noCurrency).toContain(
			"The payment provider didn&#x27;t say which currency this payment was made in. The order is in USD. Check the payment with your provider before releasing this order.",
		);
		expect(noCurrency).not.toContain("undefined");
		expect(noCurrency).not.toContain("null");

		const nothingUsable = notice(
			held({ paymentAmountMismatch: true, paymentCurrencyMismatch: true }),
		);
		expect(nothingUsable).toContain(
			"The payment received doesn&#x27;t match this order. Check the payment with your provider before releasing this order.",
		);
		expect(nothingUsable.match(/<p /g)?.length).toBe(1);
		expect(nothingUsable).not.toContain("undefined");
	});

	it("shows one line per reason", () => {
		const html = notice(held({ ...currencyMismatch, stockOversold: true }));
		expect(html.match(/<p /g)?.length).toBe(2);
	});

	it("shows nothing when held by hand or not on hold", () => {
		expect(notice(held({}))).toBe("");
		expect(notice(held({ stockOversold: true }, "processing"))).toBe("");
	});
});
