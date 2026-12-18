import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import {
	ACCOUNT_LINK_TTL_MS,
	issueToken,
	subscriptionManageUrl,
	verifyToken,
} from "../src/subscriptions/tokens";

function makeCtx(): PluginContext {
	const store = new Map<string, unknown>();
	return {
		kv: {
			async get<T>(key: string): Promise<T | null> {
				return (store.get(key) as T | undefined) ?? null;
			},
			async set(key: string, value: unknown) {
				store.set(key, value);
			},
		},
		url: (path: string) => `https://shop.example${path}`,
	} as unknown as PluginContext;
}

describe("subscription manage links", () => {
	it("gives a page URL whose token verifies, keeping a provider id's colon readable", async () => {
		const ctx = makeCtx();
		const url = await subscriptionManageUrl(ctx, { stripeSubscriptionId: "paystack:PLN_abc" });
		expect(url.startsWith("https://shop.example/subscriptions/paystack:PLN_abc.")).toBe(true);
		const token = decodeURIComponent(url.slice("https://shop.example/subscriptions/".length));
		expect(await verifyToken(ctx, token)).toEqual({ ok: true, subscriptionId: "paystack:PLN_abc" });
	});

	it("lasts the time it is given", async () => {
		const ctx = makeCtx();
		const before = Date.now();
		const url = await subscriptionManageUrl(
			ctx,
			{ stripeSubscriptionId: "sub_1" },
			{ ttlMs: ACCOUNT_LINK_TTL_MS },
		);
		const exp = Number(url.split("/subscriptions/")[1]?.split(".")[1]);
		expect(exp).toBeGreaterThanOrEqual(before + ACCOUNT_LINK_TTL_MS);
		expect(exp).toBeLessThan(before + ACCOUNT_LINK_TTL_MS + 5_000);
	});
});

describe("verifying an expired subscription token", () => {
	it("refuses it with no subscription id by default", async () => {
		const ctx = makeCtx();
		const token = await issueToken(ctx, { subscriptionId: "sub_1", ttlMs: -1_000 });
		expect(await verifyToken(ctx, token)).toEqual({ ok: false, reason: "expired" });
	});

	it("names the subscription when asked, but still refuses it", async () => {
		const ctx = makeCtx();
		const token = await issueToken(ctx, { subscriptionId: "sub_1", ttlMs: -1_000 });
		expect(await verifyToken(ctx, token, { allowExpired: true })).toEqual({
			ok: false,
			reason: "expired",
			subscriptionId: "sub_1",
		});
	});

	it("still checks the signature of an expired token", async () => {
		const ctx = makeCtx();
		const token = await issueToken(ctx, { subscriptionId: "sub_1", ttlMs: -1_000 });
		const forged = token.replace(/^sub_1\./, "sub_2.");
		const result = await verifyToken(ctx, forged, { allowExpired: true });
		expect(result.ok).toBe(false);
		expect(result.reason).toBe("signature mismatch");
		expect(result.subscriptionId).toBeUndefined();
	});

	it("verifies a live token the same way with or without the option", async () => {
		const ctx = makeCtx();
		const token = await issueToken(ctx, { subscriptionId: "sub_1" });
		expect(await verifyToken(ctx, token, { allowExpired: true })).toEqual({
			ok: true,
			subscriptionId: "sub_1",
		});
	});
});
