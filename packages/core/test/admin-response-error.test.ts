/**
 * Failed admin requests show the server's reason, not "Request failed with 409".
 */

import { describe, expect, it } from "bun:test";
import { AdminApiError, responseError, responseErrorMessage } from "../src/admin/response-error";

const fallback = "Request failed with 409";
const json = (body: unknown, status = 409) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("admin request error message", () => {
	it("shows a DashCommerce route's error text", async () => {
		// What core's refund route returns when Paystack refuses a refund below its minimum.
		const res = json(
			{ error: "The minimum amount you may send in a single refund at this time is: KES5.00" },
			400,
		);
		expect(await responseErrorMessage(res, "Request failed with 400")).toBe(
			"The minimum amount you may send in a single refund at this time is: KES5.00",
		);
	});

	it("shows the message inside a structured error, as core's admin-only routes send", async () => {
		const res = json(
			{ error: { code: "ADMIN_ONLY", message: "Only an admin can issue refunds." } },
			403,
		);
		expect(await responseErrorMessage(res, fallback)).toBe("Only an admin can issue refunds.");
	});

	it("shows an EmDash route's error message", async () => {
		const res = json({ error: { code: "FORBIDDEN", message: "Insufficient permissions" } }, 403);
		expect(await responseErrorMessage(res, fallback)).toBe("Insufficient permissions");
	});

	it("falls back when the body isn't JSON or has no message", async () => {
		expect(await responseErrorMessage(new Response("Bad Gateway", { status: 502 }), fallback)).toBe(
			fallback,
		);
		expect(await responseErrorMessage(json({ ok: false }), fallback)).toBe(fallback);
		expect(await responseErrorMessage(json({ error: "   " }), fallback)).toBe(fallback);
	});

	it("keeps the body on the thrown error, so a form can mark each field", async () => {
		const res = json(
			{ error: "invalid_settings", errors: { stripeSecretKey: "Must start with sk_" } },
			400,
		);
		const err = await responseError(res, "Request failed with 400");
		expect(err.message).toBe("invalid_settings");
		expect(err.body).toEqual({
			error: "invalid_settings",
			errors: { stripeSecretKey: "Must start with sk_" },
		});
	});
});

describe("admin request error details", () => {
	it("keeps the status, code and other fields of a structured error", async () => {
		const err = await responseError(
			json({
				error: {
					code: "REFUND_UNCONFIRMED",
					message: "We couldn't confirm whether this refund went through.",
					refundRequestId: "refund:abc",
					amount: 10000,
					currency: "KES",
				},
			}),
			fallback,
		);
		expect(err).toBeInstanceOf(AdminApiError);
		expect(err.message).toBe("We couldn't confirm whether this refund went through.");
		expect(err.status).toBe(409);
		expect(err.code).toBe("REFUND_UNCONFIRMED");
		expect(err.details).toEqual({ refundRequestId: "refund:abc", amount: 10000, currency: "KES" });
	});

	it("has no code for a plain string error or a body that isn't JSON", async () => {
		const plain = await responseError(json({ error: "Order not found" }, 404), fallback);
		expect(plain).toMatchObject({
			message: "Order not found",
			status: 404,
			code: undefined,
			details: {},
		});
		const html = await responseError(
			new Response("Bad Gateway", { status: 502 }),
			"Request failed with 502",
		);
		expect(html).toMatchObject({
			message: "Request failed with 502",
			status: 502,
			code: undefined,
		});
	});
});
