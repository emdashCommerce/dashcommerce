/**
 * Paystack answers a declined charge with the headline "Charge attempted"
 * and the real reason in `data.message`. The error carries that reason, so
 * staff see why (e.g. "use the test mobile money number").
 */

import { describe, expect, it } from "bun:test";
import type { PaymentProviderRuntimeContext } from "@dashcommerce/core/payment-provider";
import { PaystackApiError, call } from "../src/client";

function ctxAnswering(status: number, body: unknown): PaymentProviderRuntimeContext {
	return {
		http: { fetch: async () => new Response(JSON.stringify(body), { status }) },
		log: { debug() {}, info() {}, warn() {}, error() {} },
	} as unknown as PaymentProviderRuntimeContext;
}

const client = { secretKey: "sk_test_x" };

describe("Paystack error messages", () => {
	it("uses data.message when Paystack declines a charge", async () => {
		const ctx = ctxAnswering(400, {
			status: false,
			message: "Charge attempted",
			data: {
				status: "failed",
				message:
					"Declined. Please use the test mobile money number since you are doing a test transaction.",
			},
		});
		const err = await call(ctx, { client, path: "/charge", body: {} }).catch((e) => e);
		expect(err).toBeInstanceOf(PaystackApiError);
		expect((err as Error).message).toBe(
			"Declined. Please use the test mobile money number since you are doing a test transaction.",
		);
	});

	it("keeps the headline when there is no detail", async () => {
		const ctx = ctxAnswering(401, { status: false, message: "Invalid key" });
		const err = await call(ctx, { client, path: "/balance", method: "GET" }).catch((e) => e);
		expect((err as Error).message).toBe("Invalid key");
	});
});
