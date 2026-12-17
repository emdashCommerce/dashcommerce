import { describe, expect, it } from "bun:test";
import { hashToken } from "../src/accounts/tokens";
import { accountRoutes } from "../src/routes/account";
import { signedIn } from "./helpers/accounts-harness";

const me = accountRoutes["account/me"];
const profile = accountRoutes["account/profile"];
const signOut = accountRoutes["account/sign-out"];

describe("account session gate", () => {
	it("me answers 401 without a cookie and the buyer with one", async () => {
		const h = await signedIn();
		const anon = await h.call(me);
		expect(anon.status).toBe(401);
		expect(await anon.json()).toEqual({ error: "Not signed in" });
		const res = await h.call(me, { cookie: h.cookie });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			email: "buyer@example.com",
			acceptsMarketing: false,
			addresses: [],
		});
	});

	it("an expired session is 401 and is deleted", async () => {
		const h = await signedIn();
		const id = await hashToken(h.cookie);
		const row = h.getCol("customer_sessions").get(id) as Record<string, unknown>;
		h.getCol("customer_sessions").set(id, {
			...row,
			expiresAt: new Date(Date.now() - 1).toISOString(),
		});
		expect((await h.call(me, { cookie: h.cookie })).status).toBe(401);
		expect(h.getCol("customer_sessions").has(id)).toBe(false);
	});

	it("account routes 404 when accounts are off, even with a session", async () => {
		const h = await signedIn();
		h.kvStore.set("settings:customerAccountsEnabled", false);
		expect((await h.call(me, { cookie: h.cookie })).status).toBe(404);
		expect((await h.call(profile, { cookie: h.cookie, input: { firstName: "A" } })).status).toBe(
			404,
		);
	});

	it("profile trims names, caps them at 100 chars and saves acceptsMarketing", async () => {
		const h = await signedIn();
		const res = await h.call(profile, {
			cookie: h.cookie,
			input: { firstName: "  Ada  ", lastName: "x".repeat(150), acceptsMarketing: true },
		});
		expect(res.status).toBe(200);
		const c = h.getCol("customers").get(h.customerId) as Record<string, unknown>;
		expect(c.firstName).toBe("Ada");
		expect((c.lastName as string).length).toBe(100);
		expect(c.acceptsMarketing).toBe(true);
	});

	it("profile with a foreign Origin is 403 and changes nothing", async () => {
		const h = await signedIn();
		const res = await h.call(profile, {
			cookie: h.cookie,
			input: { firstName: "Mallory" },
			origin: "https://evil.example",
		});
		expect(res.status).toBe(403);
		expect(
			(h.getCol("customers").get(h.customerId) as Record<string, unknown>).firstName,
		).toBeUndefined();
	});

	it("sign-out deletes the session so the cookie stops working", async () => {
		const h = await signedIn();
		expect(await (await h.call(signOut, { cookie: h.cookie, input: {} })).json()).toEqual({
			ok: true,
		});
		expect((await h.call(me, { cookie: h.cookie })).status).toBe(401);
	});
});
