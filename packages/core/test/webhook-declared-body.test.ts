/**
 * EmDash declared request.body (text) on checkout/webhook — supersedes body-clone patch for HMAC.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { toNativeRoutes } from "../src/sandbox-entry";
import { EMDASH_BODY_CONSUMED_ERROR, webhookRoutes } from "../src/routes/webhook";
import { createMockPaymentProvider, registerPaymentProvider, resetPaymentProviders } from "../src/payment-provider";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

async function hmacHex(secret: string, data: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
	return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const mockSettings = {
	"settings:paymentProvider": "mock",
	"settings:mockSecretKey": "mock-secret",
	"settings:mockWebhookSecret": "test-secret",
};

afterEach(() => resetPaymentProviders());

describe("declared webhook body", () => {
	it("toNativeRoutes exposes text body declaration on checkout/webhook", () => {
		const native = toNativeRoutes(webhookRoutes);
		expect(native["checkout/webhook"]?.request).toEqual({
			body: "text",
			maxBytes: 8 * 1024 * 1024,
		});
	});

	it("verifies HMAC using routeCtx.input as the exact raw string", async () => {
		registerPaymentProvider(createMockPaymentProvider({ id: "mock" }), { override: true });
		const secret = "test-secret";
		const payload = JSON.stringify({ id: "evt_1", type: "ping", data: { object: {} } });
		const timestamp = Math.floor(Date.now() / 1000);
		const sig = await hmacHex(secret, `${timestamp}.${payload}`);
		const { ctx } = makeRouteContext(mockSettings);
		const res = await deliverWebhook(ctx, payload, {
			"x-mock-signature": `t=${timestamp},v1=${sig}`,
		});
		expect(res.status).toBe(200);
	});

	it("HMAC fails when the signature was computed on different bytes than routeCtx.input", async () => {
		registerPaymentProvider(
			{
				...createMockPaymentProvider({ id: "mock" }),
				async verifyWebhook(input) {
					if (input.secret !== "test-secret") return { ok: false, reason: "secret mismatch" };
					const header = input.signatureHeader ?? "";
					const match = /^t=(\d+),v1=([a-f0-9]+)$/.exec(header);
					if (!match) return { ok: false, reason: "bad header" };
					const expected = await hmacHex(input.secret, `${match[1]}.${input.rawBody}`);
					return expected === match[2]
						? { ok: true as const }
						: { ok: false, reason: "body bytes mismatch" };
				},
			},
			{ override: true },
		);
		const payload = '{ "id": "evt_ws", "type": "ping" }';
		const canonical = JSON.stringify({ id: "evt_ws", type: "ping" });
		expect(payload).not.toBe(canonical);
		const timestamp = Math.floor(Date.now() / 1000);
		const sig = await hmacHex("test-secret", `${timestamp}.${canonical}`);
		const { ctx } = makeRouteContext(mockSettings);
		const res = await deliverWebhook(ctx, payload, {
			"x-mock-signature": `t=${timestamp},v1=${sig}`,
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toMatch(/Invalid signature|body bytes mismatch/);
	});

	it("fails when input is parsed JSON instead of the raw payload", async () => {
		registerPaymentProvider(createMockPaymentProvider({ id: "mock" }), { override: true });
		const payload = JSON.stringify({ id: "evt_bad", type: "ping" });
		const req = new Request("http://test/checkout/webhook", {
			method: "POST",
			headers: { "x-mock-signature": "signed" },
			body: payload,
		});
		await req.json();
		const { ctx } = makeRouteContext(mockSettings);
		const res = (await webhookRoutes["checkout/webhook"].handler(
			{ ...ctx, request: req, input: { id: "evt_bad" } } as never,
			ctx,
		)) as Response;
		expect(res.status).toBe(500);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe(EMDASH_BODY_CONSUMED_ERROR);
	});
});