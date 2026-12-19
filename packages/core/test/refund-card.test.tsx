/**
 * The refund card after a refused or unconfirmed refund. A refund the server
 * holds as unconfirmed comes back locked after a reload; a refusal unlocks
 * the card with the provider's reason.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	RefundCard,
	holdFromError,
	refundFailure,
	refusedMessage,
} from "../src/admin/pages/OrderDetailPage";
import { AdminApiError } from "../src/admin/response-error";
import type { Order, OrderItem } from "../src/types";

const kes = (amount: number) => ({ amount, currency: "KES" });
const order = {
	id: "ord_1",
	orderNumber: "1001",
	currency: "KES",
	status: "processing",
	paidTotal: kes(150000),
	refundedTotal: kes(0),
} as unknown as Order;
const items: OrderItem[] = [];

function card(unconfirmedRefund: Parameters<typeof RefundCard>[0]["unconfirmedRefund"]) {
	return renderToStaticMarkup(
		<RefundCard
			order={order}
			items={items}
			unconfirmedRefund={unconfirmedRefund}
			onRefunded={() => {}}
		/>,
	);
}

describe("refund card", () => {
	it("offers a new refund when nothing is held", () => {
		const html = card(null);
		expect(html).toContain(">Issue refund</button>");
		expect(html).not.toContain("Refund not confirmed");
	});

	it("comes back locked to the held refund after a reload", () => {
		const html = card({
			refundRequestId: "refund:held",
			amount: 10000,
			currency: "KES",
			reason: "Damaged",
		});
		expect(html).toContain("Refund not confirmed");
		expect(html).toMatch(/We couldn’t confirm whether the refund of KES\s?100(\.00)? went through/);
		expect(html).toContain("Check refund status");
		expect(html).not.toContain(">Issue refund</button>");
		// Amount and reason show the held refund and can't be changed.
		const input = (value: string) =>
			html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))?.[0];
		expect(input("100")).toContain('disabled=""');
		expect(input("Damaged")).toContain('disabled=""');
	});
});

describe("restock toggle", () => {
	// The server restocks only when the refund covers the remaining balance.
	const mug = [{ id: "item_1", isDigital: false }] as unknown as OrderItem[];
	const withMug = (unconfirmedRefund: Parameters<typeof RefundCard>[0]["unconfirmedRefund"]) =>
		renderToStaticMarkup(
			<RefundCard
				order={order}
				items={mug}
				unconfirmedRefund={unconfirmedRefund}
				onRefunded={() => {}}
			/>,
		);

	it("is hidden until an amount covers the balance", () => {
		expect(withMug(null)).not.toContain("Restock items");
	});

	it("is hidden for a held partial refund", () => {
		const html = withMug({ refundRequestId: "refund:held", amount: 10000, currency: "KES" });
		expect(html).not.toContain("Restock items");
	});

	it("shows for a held refund of the whole balance", () => {
		const html = withMug({
			refundRequestId: "refund:held",
			amount: 150000,
			currency: "KES",
			restock: true,
		});
		expect(html).toContain("Restock items");
	});

	it("never shows on a digital-only order", () => {
		const html = renderToStaticMarkup(
			<RefundCard
				order={order}
				items={[{ id: "item_2", isDigital: true }] as unknown as OrderItem[]}
				unconfirmedRefund={{ refundRequestId: "refund:held", amount: 150000, currency: "KES" }}
				onRefunded={() => {}}
			/>,
		);
		expect(html).not.toContain("Restock items");
	});
});

describe("refund card helpers", () => {
	it("reads the held refund from a REFUND_UNCONFIRMED error", () => {
		const err = new AdminApiError("Not confirmed", 409, "REFUND_UNCONFIRMED", {
			refundRequestId: "refund:held",
			amount: 10000,
			currency: "KES",
			restock: true,
		});
		expect(holdFromError(err)).toEqual({
			refundRequestId: "refund:held",
			amount: 10000,
			currency: "KES",
			restock: true,
		});
		expect(holdFromError(new AdminApiError("x", 409, "REFUND_UNCONFIRMED", {}))).toBeNull();
	});

	it("unlocks only when the server says nothing was or could be sent", () => {
		expect(refundFailure(new AdminApiError("Too small", 422, "REFUND_REFUSED"))).toBe("refused");
		expect(refundFailure(new AdminApiError("Bad amount", 400))).toBe("not_sent");
		expect(refundFailure(new AdminApiError("Admins only", 403))).toBe("not_sent");
		expect(refundFailure(new AdminApiError("No order", 404))).toBe("not_sent");
		expect(refundFailure(new AdminApiError("Held", 409, "REFUND_UNCONFIRMED"))).toBe("unconfirmed");
		expect(refundFailure(new AdminApiError("Down", 502))).toBe("unconfirmed");
		expect(refundFailure(new TypeError("Failed to fetch"))).toBe("unconfirmed");
	});

	it("words a refusal without a doubled full stop", () => {
		expect(
			refusedMessage("The minimum amount you may send in a single refund at this time is: KES5.00"),
		).toBe(
			"The minimum amount you may send in a single refund at this time is: KES5.00. Nothing was refunded.",
		);
		expect(refusedMessage("Charge ch_1 has already been refunded.")).toBe(
			"Charge ch_1 has already been refunded. Nothing was refunded.",
		);
	});
});
