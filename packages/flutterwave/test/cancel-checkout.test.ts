/**
 * Pressing Pay again stops the earlier hosted checkout: the provider
 * disables its link, then checks whether it was paid anyway. Fixtures only:
 * the shapes follow Flutterwave's docs (no test keys to check them live).
 */

import { describe, expect, it } from "bun:test";
import type { PaymentProviderRuntimeContext } from "@dashcommerce/core/payment-provider";
import { flutterwavePaymentProvider } from "../src/provider";

const credentials = { secretKey: "flw-fixture-secret" };
const TX_REF = "dc-0123456789abcdef0123456789abcdef";
const LINK = "https://checkout.flutterwave.com/v3/hosted/pay/abc123";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

interface Seen {
	method: string;
	path: string;
	auth: string | null;
	body: unknown;
}

/** A Flutterwave that answers the disable call and the verify call. */
function flutterwave(answers: { disable?: Response; verify?: Response }) {
	const seen: Seen[] = [];
	const ctx: PaymentProviderRuntimeContext = {
		http: {
			async fetch(url, init) {
				const parsed = new URL(url);
				seen.push({
					method: init?.method ?? "GET",
					path: `${parsed.pathname}${parsed.search}`,
					auth: new Headers(init?.headers).get("Authorization"),
					body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
				});
				if (parsed.pathname === "/v3/payments/link/disable") {
					return (
						answers.disable ?? json({ status: "success", message: "LINK DISABLED", data: true })
					);
				}
				if (parsed.pathname === "/v3/transactions/verify_by_reference") {
					return (
						answers.verify ??
						json(
							{ status: "error", message: "No transaction was found for this id", data: null },
							400,
						)
					);
				}
				throw new Error(`Unexpected request: ${url}`);
			},
		},
		log: { info() {}, warn() {}, error() {} },
	};
	return { ctx, seen };
}

/** A transaction started this many minutes ago, as Flutterwave dates it. */
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function verified(
	status: string,
	txRef = TX_REF,
	createdAt: string | null = minutesAgo(2),
): Response {
	return json({
		status: "success",
		message: "Transaction fetched successfully",
		data: {
			id: 908790,
			tx_ref: txRef,
			amount: 25,
			currency: "KES",
			status,
			...(createdAt === null ? {} : { created_at: createdAt }),
		},
	});
}

const cancel = (ctx: PaymentProviderRuntimeContext, checkoutUrl: string | null = LINK) =>
	flutterwavePaymentProvider.cancelCheckout?.(
		ctx,
		{
			checkoutReference: TX_REF,
			...(checkoutUrl ? { checkoutUrl } : {}),
			orderDraftId: "0123456789abcdef0123456789abcdef",
		},
		credentials,
	);

describe("Flutterwave cancelCheckout", () => {
	it("disables the stored link with the secret key, then reports it cancelled", async () => {
		const { ctx, seen } = flutterwave({});
		expect(await cancel(ctx)).toEqual({ status: "cancelled" });
		expect(seen[0]).toEqual({
			method: "POST",
			path: "/v3/payments/link/disable",
			auth: `Bearer ${credentials.secretKey}`,
			body: { link: LINK },
		});
		expect(seen[1]?.path).toBe(`/v3/transactions/verify_by_reference?tx_ref=${TX_REF}`);
	});

	it("counts a link that is already disabled as cancelled", async () => {
		const { ctx } = flutterwave({
			disable: json(
				{ status: "error", message: "This payment link is currently inactive", data: null },
				400,
			),
		});
		expect(await cancel(ctx)).toEqual({ status: "cancelled" });
	});

	it("counts a failed payment on the disabled link as cancelled", async () => {
		const { ctx } = flutterwave({ verify: verified("failed") });
		expect(await cancel(ctx)).toEqual({ status: "cancelled" });
	});

	it("reports a payment that went through as paid", async () => {
		const { ctx } = flutterwave({ verify: verified("successful") });
		expect(await cancel(ctx)).toEqual({ status: "paid" });
	});

	it("reports a mobile-money prompt still pending as processing", async () => {
		const { ctx } = flutterwave({ verify: verified("pending", TX_REF, minutesAgo(2)) });
		expect(await cancel(ctx)).toEqual({ status: "processing" });
	});

	it("counts a pending charge abandoned over 15 minutes ago as cancelled", async () => {
		const { ctx } = flutterwave({ verify: verified("pending", TX_REF, minutesAgo(16)) });
		expect(await cancel(ctx)).toEqual({ status: "cancelled" });
	});

	it("counts a pending charge with no readable start time as cancelled", async () => {
		for (const createdAt of [null, "not a date"]) {
			const { ctx } = flutterwave({ verify: verified("pending", TX_REF, createdAt) });
			expect(await cancel(ctx)).toEqual({ status: "cancelled" });
		}
	});

	it("throws when Flutterwave refuses the link", async () => {
		const { ctx } = flutterwave({
			disable: json({ status: "error", message: "Invalid Link", data: null }, 400),
		});
		await expect(cancel(ctx)).rejects.toThrow("Invalid Link");
	});

	it("throws when the verify names another checkout", async () => {
		const { ctx } = flutterwave({ verify: verified("successful", "dc-someone-else") });
		await expect(cancel(ctx)).rejects.toThrow(/different checkout reference/);
	});

	it("throws on an outage, so core goes on and logs it", async () => {
		const { ctx } = flutterwave({
			disable: json({ status: "error", message: "Service unavailable", data: null }, 503),
		});
		await expect(cancel(ctx)).rejects.toThrow("Service unavailable");
	});

	describe("on-page (Inline) checkout, which has no link", () => {
		it("reports a payment made there as paid, without a disable call", async () => {
			const { ctx, seen } = flutterwave({ verify: verified("successful") });
			expect(await cancel(ctx, null)).toEqual({ status: "paid" });
			expect(seen.map((s) => s.path.split("?")[0])).toEqual([
				"/v3/transactions/verify_by_reference",
			]);
		});

		it("throws rather than claim an unpaid one was stopped", async () => {
			const { ctx } = flutterwave({});
			await expect(cancel(ctx, null)).rejects.toThrow(/no way to stop an on-page checkout/);
		});
	});
});
