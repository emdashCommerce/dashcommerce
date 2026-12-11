/**
 * When a provider can't send the vendor split core planned (the vendors'
 * shares leave the shop nothing to pay the provider's fee from, say),
 * create-session answers with a 409 the customer can read, not a 500.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import {
	SplitNotPossibleError,
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import sandbox from "../src/sandbox-entry";
import { makeRouteContext, ticketCart } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const mockSettings = {
	"settings:paymentProvider": "mock",
	"settings:checkoutMode": "hosted",
	"settings:mockSecretKey": "mock-secret-key",
	"settings:mockWebhookSecret": "test-secret",
};

function providerThrowing(err: Error) {
	return {
		...createMockPaymentProvider({ id: "mock" }),
		async initCheckout(): Promise<never> {
			throw err;
		},
	};
}

async function createSession(ctx: import("emdash").PluginContext, sessionId: string) {
	await ctx.kv.set(`cart:${sessionId}`, ticketCart(sessionId));
	const routeCtx = {
		...ctx,
		request: new Request("http://test/checkout/create-session", {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: `dashcommerce_sid=${sessionId}` },
		}),
		input: { customerEmail: "supporter@example.com" },
	} as unknown as RouteContext;
	return (await sandbox.routes["checkout/create-session"].handler(routeCtx, ctx)) as Response;
}

const SPLIT_REFUSED = {
	error:
		"This order can't be paid in one checkout right now. Try buying the items separately, or contact the shop.",
	code: "split_not_possible",
};

describe("create-session when the provider can't send the vendor split", () => {
	it("answers 409 with a message for the shopper, and logs the reason for the shop", async () => {
		registerPaymentProvider(
			providerThrowing(
				new SplitNotPossibleError("Split allocations take the whole checkout amount"),
			),
			{ override: true },
		);
		const { ctx, logs } = makeRouteContext(mockSettings);
		const res = await createSession(ctx, "sess_split_refused");
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(SPLIT_REFUSED);
		expect(logs).toContainEqual(
			expect.objectContaining({
				level: "warn",
				meta: { providerId: "mock", reason: "Split allocations take the whole checkout amount" },
			}),
		);
	});

	it("recognises the error by its code, so a provider defining its own works", async () => {
		const foreign = Object.assign(new Error("no share left for the fee"), {
			code: "split_not_possible",
		});
		registerPaymentProvider(providerThrowing(foreign), { override: true });
		const { ctx } = makeRouteContext(mockSettings);
		const res = await createSession(ctx, "sess_split_foreign");
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(SPLIT_REFUSED);
	});
});
