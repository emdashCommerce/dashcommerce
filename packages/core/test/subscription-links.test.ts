import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { linkProblem } from "../src/astro/islands/SubscriptionPortalIsland";
import { subscriptionsPublicRoutes } from "../src/routes/subscriptions-public";
import {
	ACCOUNT_LINK_TTL_MS,
	issueToken,
	subscriptionManageUrl,
	verifyToken,
} from "../src/subscriptions/tokens";
import { makeRouteContext } from "./helpers/route-harness";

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

// ── Routes ────────────────────────────────────────────────────────────────

type Handler = { handler: (r: RouteContext, c: PluginContext) => Promise<Response> };
const routes = subscriptionsPublicRoutes as unknown as Record<string, Handler>;
function route(name: string): Handler {
	const found = routes[name];
	if (!found) throw new Error(`No route ${name}`);
	return found;
}

async function post(ctx: PluginContext, name: string, input: unknown): Promise<Response> {
	const request = new Request(`http://localhost/_emdash/api/plugins/dashcommerce/${name}`, {
		method: "POST",
	});
	return route(name).handler({ request, input } as unknown as RouteContext, ctx);
}

async function getState(ctx: PluginContext, token: string): Promise<Response> {
	const request = new Request(
		`http://localhost/_emdash/api/plugins/dashcommerce/subscriptions/state?token=${encodeURIComponent(token)}`,
	);
	return route("subscriptions/state").handler({ request } as unknown as RouteContext, ctx);
}

function shop(opts: { customerEmail?: string | null } = {}) {
	const h = makeRouteContext({});
	h.getCol("subscriptions").set("s1", {
		stripeSubscriptionId: "paystack:PLN_abc",
		providerId: "paystack",
		customerId: "cust_1",
		productId: "prod_ticket",
		status: "active",
		currency: "KES",
		unitAmount: { currency: "KES", amount: 150_000 },
		quantity: 1,
		interval: "month",
		intervalCount: 1,
		currentPeriodStart: "2026-12-01T00:00:00.000Z",
		currentPeriodEnd: "2027-01-01T00:00:00.000Z",
		cancelAtPeriodEnd: false,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	});
	if (opts.customerEmail !== null) {
		h.getCol("customers").set("cust_1", {
			email: opts.customerEmail ?? "owner@example.com",
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-01T00:00:00.000Z",
		});
	}
	const sent: Array<{ to: string; subject: string; text: string }> = [];
	(h.ctx as unknown as { email: unknown }).email = {
		async send(m: { to: string; subject: string; text: string }) {
			sent.push(m);
		},
	};
	return { ...h, sent };
}

describe("subscriptions/state on a bad link", () => {
	it("says an expired link is expired, and anything else is invalid", async () => {
		const { ctx } = shop();
		const expired = await issueToken(ctx, { subscriptionId: "paystack:PLN_abc", ttlMs: -1_000 });
		const res = await getState(ctx, expired);
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "link_expired" });

		const forged = expired.replace("PLN_abc", "PLN_xyz");
		const bad = await getState(ctx, forged);
		expect(bad.status).toBe(401);
		expect(await bad.json()).toMatchObject({ code: "link_invalid" });
	});

	it("answers an expired link the same way on the action routes", async () => {
		const { ctx } = shop();
		const expired = await issueToken(ctx, { subscriptionId: "paystack:PLN_abc", ttlMs: -1_000 });
		const res = await post(ctx, "subscriptions/cancel", { token: expired, mode: "immediate" });
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "link_expired" });
	});
});

describe("subscriptions/new-link", () => {
	it("emails a fresh 7-day link to the address on file, and only that address", async () => {
		const { ctx, sent } = shop();
		const expired = await issueToken(ctx, { subscriptionId: "paystack:PLN_abc", ttlMs: -1_000 });
		const before = Date.now();
		const res = await post(ctx, "subscriptions/new-link", {
			token: expired,
			email: "attacker@example.com",
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ sent: true });

		expect(sent).toHaveLength(1);
		expect(sent[0]?.to).toBe("owner@example.com");
		expect(sent[0]?.subject).toBe("Your subscription link for Shop");
		const fresh = sent[0]?.text.match(/https:\/\/shop\.example\/subscriptions\/(\S+)/)?.[1] ?? "";
		const token = decodeURIComponent(fresh);
		expect(await verifyToken(ctx, token)).toEqual({ ok: true, subscriptionId: "paystack:PLN_abc" });
		const exp = Number(token.split(".")[1]);
		expect(exp).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60 * 1000);
	});

	it("sends at most one link every five minutes, and still answers 200", async () => {
		const { ctx, sent, kvStore } = shop();
		const expired = await issueToken(ctx, { subscriptionId: "paystack:PLN_abc", ttlMs: -1_000 });
		expect((await post(ctx, "subscriptions/new-link", { token: expired })).status).toBe(200);
		const again = await post(ctx, "subscriptions/new-link", { token: expired });
		expect(again.status).toBe(200);
		expect(await again.json()).toEqual({ sent: true });
		expect(sent).toHaveLength(1);

		kvStore.set("state:subNewLinkSentAt:s1", new Date(Date.now() - 6 * 60 * 1000).toISOString());
		await post(ctx, "subscriptions/new-link", { token: expired });
		expect(sent).toHaveLength(2);
	});

	it("refuses a link with a bad signature or an unknown subscription", async () => {
		const { ctx, sent } = shop();
		const expired = await issueToken(ctx, { subscriptionId: "paystack:PLN_abc", ttlMs: -1_000 });
		const forged = await post(ctx, "subscriptions/new-link", {
			token: expired.replace("PLN_abc", "PLN_xyz"),
		});
		expect(forged.status).toBe(401);
		expect(await forged.json()).toMatchObject({ code: "link_invalid" });

		const unknown = await issueToken(ctx, { subscriptionId: "paystack:PLN_gone" });
		const res = await post(ctx, "subscriptions/new-link", { token: unknown });
		expect(res.status).toBe(401);
		expect(sent).toHaveLength(0);

		expect((await post(ctx, "subscriptions/new-link", {})).status).toBe(400);
	});

	it("answers 200 and sends nothing when the subscription has no email", async () => {
		const { ctx, sent } = shop({ customerEmail: null });
		const token = await issueToken(ctx, { subscriptionId: "paystack:PLN_abc" });
		const res = await post(ctx, "subscriptions/new-link", { token });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ sent: true });
		expect(sent).toHaveLength(0);
	});
});

describe("the subscription page's reading of a bad link", () => {
	const res = (status: number) => new Response(null, { status });
	it("offers a new link only for an expired one", () => {
		expect(linkProblem(res(401), { code: "link_expired" })).toBe("expired");
		expect(linkProblem(res(401), { code: "link_invalid" })).toBe("invalid");
		expect(linkProblem(res(401), {})).toBe("invalid");
		expect(linkProblem(res(404), {})).toBeNull();
		expect(linkProblem(res(200), {})).toBeNull();
	});
});
