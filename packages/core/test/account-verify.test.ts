import { describe, expect, it } from "bun:test";
import { hashToken } from "../src/accounts/tokens";
import { accountRoutes } from "../src/routes/account";
import { accountsHarness } from "./helpers/accounts-harness";

const linkRoute = accountRoutes["account/sign-in-link"];
const verifyRoute = accountRoutes["account/verify"];
const EXPIRED = "This sign-in link has expired or was already used.";

async function linkFor(h: ReturnType<typeof accountsHarness>, email: string): Promise<string> {
	await h.call(linkRoute, { input: { email } });
	const text = h.sent.at(-1)?.text ?? "";
	return new URL(text.match(/https?:\/\/\S+/)?.[0] ?? "").searchParams.get("token") ?? "";
}

const customers = (h: ReturnType<typeof accountsHarness>) =>
	[...h.getCol("customers").entries()].map(([id, d]) => ({
		id,
		...(d as Record<string, unknown>),
	}));

describe("account/verify", () => {
	it("signs in a new buyer and creates their customer record", async () => {
		const h = accountsHarness();
		const token = await linkFor(h, "new@example.com");
		const res = await h.call(verifyRoute, { input: { token } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { sessionToken: string; expiresAt: string };
		expect(body.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const days = (Date.parse(body.expiresAt) - Date.now()) / 86_400_000;
		expect(days).toBeGreaterThan(29.9);
		expect(days).toBeLessThan(30.1);
		const [c] = customers(h);
		expect(c).toMatchObject({ email: "new@example.com", ordersCount: 0 });
		expect(c.accountCreatedAt).toBeString();
		expect(c.lastSignInAt).toBeString();
		const session = h.getCol("customer_sessions").get(await hashToken(body.sessionToken));
		expect(session).toMatchObject({ customerId: c.id });
	});

	it("mixed-case email finds the existing customer", async () => {
		const h = accountsHarness();
		h.getCol("customers").set("cust_bob", {
			email: "bob@example.com",
			ordersCount: 2,
			totalSpent: {},
			acceptsMarketing: false,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		const token = await linkFor(h, "BOB@example.com");
		expect((await h.call(verifyRoute, { input: { token } })).status).toBe(200);
		const all = customers(h);
		expect(all).toHaveLength(1);
		expect(all[0]).toMatchObject({ id: "cust_bob", ordersCount: 2 });
		expect(all[0].accountCreatedAt).toBeString();
	});

	it("a token works once even when verified twice at once", async () => {
		const h = accountsHarness();
		const token = await linkFor(h, "twice@example.com");
		const [a, b] = await Promise.all([
			h.call(verifyRoute, { input: { token } }),
			h.call(verifyRoute, { input: { token } }),
		]);
		expect([a.status, b.status].sort()).toEqual([200, 400]);
		expect(h.getCol("customer_sessions").size).toBe(1);
	});

	it("refuses an expired token", async () => {
		const h = accountsHarness();
		const token = await linkFor(h, "late@example.com");
		const key = `state:signIn:${await hashToken(token)}`;
		h.kvStore.set(key, {
			email: "late@example.com",
			expiresAt: new Date(Date.now() - 1000).toISOString(),
		});
		const res = await h.call(verifyRoute, { input: { token } });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: EXPIRED });
		expect(h.getCol("customer_sessions").size).toBe(0);
	});

	it("refuses an unknown token", async () => {
		const h = accountsHarness();
		const res = await h.call(verifyRoute, { input: { token: "nope" } });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: EXPIRED });
	});

	it("keeps accountCreatedAt on later sign-ins", async () => {
		const h = accountsHarness();
		await h.call(verifyRoute, { input: { token: await linkFor(h, "again@example.com") } });
		const first = customers(h)[0];
		h.kvStore.delete("state:signInSentAt:again@example.com");
		await new Promise((r) => setTimeout(r, 5));
		await h.call(verifyRoute, { input: { token: await linkFor(h, "again@example.com") } });
		const second = customers(h)[0];
		expect(second.accountCreatedAt).toBe(first.accountCreatedAt);
		expect(second.lastSignInAt).not.toBe(first.lastSignInAt);
	});
});
