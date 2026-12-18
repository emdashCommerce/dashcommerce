import { describe, expect, it } from "bun:test";
import { verifyDownloadToken } from "../src/downloads/tokens";
import { accountRoutes } from "../src/routes/account";
import { verifyToken } from "../src/subscriptions/tokens";
import { signedIn } from "./helpers/accounts-harness";

const orders = accountRoutes["account/orders"];
const order = accountRoutes["account/order"];
const downloads = accountRoutes["account/downloads"];
const subscriptions = accountRoutes["account/subscriptions"];
const portal = accountRoutes["account/portal"];

function addOrder(
	h: Awaited<ReturnType<typeof signedIn>>,
	id: string,
	customerId: string,
	day: number,
) {
	h.getCol("orders").set(id, {
		orderNumber: `#${id}`,
		status: "processing",
		customerId,
		customerEmail: "buyer@example.com",
		currency: "USD",
		total: 1000,
		createdAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
	});
}

describe("account orders", () => {
	it("lists only the buyer's orders, newest first, 20 a page", async () => {
		const h = await signedIn();
		for (let d = 1; d <= 25; d++) addOrder(h, `o${d}`, h.customerId, d);
		for (let d = 1; d <= 3; d++) addOrder(h, `x${d}`, "cust_other", 28 + d);
		const first = (await (await h.call(orders, { cookie: h.cookie })).json()) as {
			items: Array<{ id: string }>;
			cursor: string | null;
			hasMore: boolean;
		};
		expect(first.items).toHaveLength(20);
		expect(first.items[0]?.id).toBe("o25");
		expect(first.hasMore).toBe(true);
		const second = (await (
			await h.call(orders, { cookie: h.cookie, query: `?cursor=${first.cursor}` })
		).json()) as { items: Array<{ id: string }>; hasMore: boolean };
		expect(second.items.map((o) => o.id)).toEqual(["o5", "o4", "o3", "o2", "o1"]);
		expect(second.hasMore).toBe(false);
	});

	it("order of another customer is 404", async () => {
		const h = await signedIn();
		addOrder(h, "mine", h.customerId, 1);
		addOrder(h, "theirs", "cust_other", 2);
		expect((await h.call(order, { cookie: h.cookie, query: "?id=mine" })).status).toBe(200);
		expect((await h.call(order, { cookie: h.cookie, query: "?id=theirs" })).status).toBe(404);
	});

	it("lists downloads by email with working links", async () => {
		const h = await signedIn();
		h.getCol("download_grants").set("g1", {
			orderId: "o1",
			orderItemId: "i1",
			productId: "prod_ticket",
			customerEmail: "buyer@example.com",
			fileIndex: 0,
			fileName: "ticket.pdf",
			maxUses: 3,
			usesCount: 1,
			expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
			createdAt: new Date().toISOString(),
		});
		h.getCol("download_grants").set("g2", {
			orderId: "o2",
			customerEmail: "someone@example.com",
			fileIndex: 0,
			fileName: "other.pdf",
			maxUses: 3,
			usesCount: 0,
			expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
		});
		const body = (await (await h.call(downloads, { cookie: h.cookie })).json()) as {
			items: Array<{ productTitle: string; fileName: string; url: string; usesLeft: number }>;
		};
		expect(body.items).toHaveLength(1);
		expect(body.items[0]).toMatchObject({
			productTitle: "Matchday ticket",
			fileName: "ticket.pdf",
			usesLeft: 2,
		});
		const token = new URL(body.items[0]?.url ?? "").searchParams.get("token") ?? "";
		expect(await verifyDownloadToken(h.ctx, token)).toMatchObject({ ok: true, grantId: "g1" });
	});

	it("lists the buyer's own subscriptions", async () => {
		const h = await signedIn();
		const base = {
			productId: "prod_ticket",
			status: "active",
			currency: "USD",
			unitAmount: { currency: "USD", amount: 500 },
			quantity: 1,
			interval: "month",
			intervalCount: 1,
			currentPeriodStart: "2026-01-01T00:00:00.000Z",
			currentPeriodEnd: "2026-02-01T00:00:00.000Z",
			cancelAtPeriodEnd: false,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		};
		h.getCol("subscriptions").set("s1", {
			...base,
			stripeSubscriptionId: "sub_1",
			customerId: h.customerId,
		});
		h.getCol("subscriptions").set("s2", {
			...base,
			stripeSubscriptionId: "sub_2",
			customerId: "cust_other",
		});
		const body = (await (await h.call(subscriptions, { cookie: h.cookie })).json()) as {
			items: Array<{ id: string }>;
		};
		expect(body.items.map((s) => s.id)).toEqual(["s1"]);
	});

	it("gives each live subscription a one-hour manage link, and none once cancelled", async () => {
		const h = await signedIn();
		const base = {
			productId: "prod_ticket",
			currency: "USD",
			unitAmount: { currency: "USD", amount: 500 },
			quantity: 1,
			interval: "month",
			intervalCount: 1,
			currentPeriodStart: "2026-01-01T00:00:00.000Z",
			currentPeriodEnd: "2026-02-01T00:00:00.000Z",
			cancelAtPeriodEnd: false,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			customerId: h.customerId,
		};
		h.getCol("subscriptions").set("s1", {
			...base,
			status: "active",
			stripeSubscriptionId: "paystack:PLN_live",
		});
		h.getCol("subscriptions").set("s2", {
			...base,
			status: "canceled",
			stripeSubscriptionId: "sub_gone",
		});
		const before = Date.now();
		const body = (await (await h.call(subscriptions, { cookie: h.cookie })).json()) as {
			items: Array<{ id: string; manageUrl: string | null }>;
		};
		const byId = Object.fromEntries(body.items.map((s) => [s.id, s.manageUrl]));
		expect(byId.s2).toBeNull();
		const url = byId.s1 ?? "";
		const prefix = url.slice(0, url.indexOf("/subscriptions/") + "/subscriptions/".length);
		expect(prefix.endsWith("/subscriptions/")).toBe(true);
		const token = decodeURIComponent(url.slice(prefix.length));
		expect(await verifyToken(h.ctx, token)).toEqual({
			ok: true,
			subscriptionId: "paystack:PLN_live",
		});
		const exp = Number(token.split(".")[1]);
		expect(exp).toBeGreaterThanOrEqual(before + 60 * 60 * 1000);
		expect(exp).toBeLessThan(before + 60 * 60 * 1000 + 10_000);
	});

	it("portal is 409 'No billing account yet' without stripeCustomerId", async () => {
		const h = await signedIn({ kv: { "settings:stripeSecretKey": "sk_test_x" } });
		const res = await h.call(portal, { cookie: h.cookie, input: {} });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "No billing account yet" });
	});

	it("portal returns Stripe's url for the buyer's own stripeCustomerId", async () => {
		const sent: URLSearchParams[] = [];
		const h = await signedIn({
			kv: { "settings:stripeSecretKey": "sk_test_x" },
			fetch: async (_url, init) => {
				sent.push(new URLSearchParams(String(init?.body)));
				return Response.json({ id: "bps_1", url: "https://billing.stripe.com/p/session/abc" });
			},
		});
		const c = h.getCol("customers").get(h.customerId) as Record<string, unknown>;
		h.getCol("customers").set(h.customerId, { ...c, stripeCustomerId: "cus_mine" });
		const res = await h.call(portal, { cookie: h.cookie, input: { customer: "cus_someone_else" } });
		expect(await res.json()).toEqual({ url: "https://billing.stripe.com/p/session/abc" });
		expect(sent[0]?.get("customer")).toBe("cus_mine");
		expect(sent[0]?.get("return_url")).toBe("https://shop.example/account");
	});
});
