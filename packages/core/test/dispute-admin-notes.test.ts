/**
 * What the admin is told about a dispute's deadline, and the check before
 * completing (shipping) an order whose dispute is still open.
 */

import { describe, expect, it } from "bun:test";
import { completeWarning } from "../src/admin/pages/OrderDetailPage";
import { composeDisputeAlert, formatDeadline } from "../src/emails/dispute";
import { timeZoneForCountry } from "../src/emails/shop-time-zone";
import type { Order, OrderDispute } from "../src/types";

const now = new Date("2026-12-06T13:57:00Z");

describe("dispute deadline in the alert", () => {
	it("gives the deadline in the shop's time zone and the time left", () => {
		expect(formatDeadline("2026-12-07T05:57:18.000Z", now, "Africa/Nairobi")).toBe(
			"Mon 7 Dec 2026, 08:57 Nairobi time (in about 16 hours)",
		);
		expect(formatDeadline("2026-12-07T05:57:18.000Z", now, "Africa/Lagos")).toBe(
			"Mon 7 Dec 2026, 06:57 Lagos time (in about 16 hours)",
		);
	});

	it("falls back to UTC without a time zone, or with an unknown one", () => {
		expect(formatDeadline("2026-12-07T05:57:18.000Z", now)).toBe(
			"Mon 7 Dec 2026, 05:57 UTC (in about 16 hours)",
		);
		expect(formatDeadline("2026-12-07T05:57:18.000Z", now, "Not/AZone")).toBe(
			"Mon 7 Dec 2026, 05:57 UTC (in about 16 hours)",
		);
	});

	it("words the time left", () => {
		expect(formatDeadline("2026-12-06T14:20:00Z", now)).toMatch(/\(in under an hour\)$/);
		expect(formatDeadline("2026-12-06T14:57:00Z", now)).toMatch(/\(in about 1 hour\)$/);
		expect(formatDeadline("2026-12-10T13:57:00Z", now)).toMatch(/\(in about 4 days\)$/);
		expect(formatDeadline("2026-12-06T10:00:00Z", now)).toMatch(/\(already passed\)$/);
		expect(formatDeadline("not a date", now)).toBe("not a date");
	});

	it("takes the zone from a shop country with one time zone only", () => {
		expect(timeZoneForCountry("KE")).toBe("Africa/Nairobi");
		expect(timeZoneForCountry("ng")).toBe("Africa/Lagos");
		expect(timeZoneForCountry("US")).toBeUndefined();
		expect(timeZoneForCountry(null)).toBeUndefined();
	});

	it("puts it in the open-dispute email", () => {
		const dispute: OrderDispute = {
			providerId: "paystack",
			providerDisputeId: "9001",
			status: "open",
			amount: { amount: 150099, currency: "KES" },
			dueAt: "2026-12-07T05:57:18.000Z",
			openedAt: now.toISOString(),
			updatedAt: now.toISOString(),
		};
		const email = composeDisputeAlert({
			order: { orderNumber: "1032", status: "processing" } as Order,
			dispute,
			providerLabel: "Paystack",
			siteName: "My Shop",
			now,
			timeZone: "Africa/Nairobi",
		});
		expect(email.text).toContain(
			"Answer by: Mon 7 Dec 2026, 08:57 Nairobi time (in about 16 hours)",
		);
	});
});

describe("completing an order with a dispute", () => {
	const open = { status: "open" } as OrderDispute;
	const lost = { status: "lost" } as OrderDispute;

	it("asks first while a dispute is open", () => {
		expect(completeWarning({ disputes: [open] }, "completed")).toMatch(/open dispute/);
	});

	it("doesn't ask without an open dispute, or for another status", () => {
		expect(completeWarning({ disputes: [lost] }, "completed")).toBeNull();
		expect(completeWarning({}, "completed")).toBeNull();
		expect(completeWarning({ disputes: [open] }, "on-hold")).toBeNull();
	});
});
