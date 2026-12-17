import { describe, expect, it } from "bun:test";
import { hashToken } from "../src/accounts/tokens";
import { accountRoutes } from "../src/routes/account";
import { accountsHarness } from "./helpers/accounts-harness";

const route = accountRoutes["account/sign-in-link"];
const linkToken = (text: string) => {
	const url = text.match(/https?:\/\/\S+/)?.[0] ?? "";
	return new URL(url).searchParams.get("token") ?? "";
};

describe("account/sign-in-link", () => {
	it("emails a link to /account/verify and stores only the hash", async () => {
		const h = accountsHarness();
		const res = await h.call(route, { input: { email: "Bob@Example.com" } });
		expect(await res.json()).toEqual({ sent: true });
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].to).toBe("bob@example.com");
		expect(h.sent[0].subject).toBe("Your sign-in link for Test Store");
		const url = new URL(h.sent[0].text.match(/https?:\/\/\S+/)?.[0] ?? "");
		expect(url.origin + url.pathname).toBe("https://shop.example/account/verify");
		const token = linkToken(h.sent[0].text);
		expect(h.kvStore.has(`state:signIn:${token}`)).toBe(false);
		expect(h.kvStore.get(`state:signIn:${await hashToken(token)}`)).toMatchObject({
			email: "bob@example.com",
		});
		expect(h.sent[0].html).toContain("expires in 15 minutes");
	});

	it("answers the same for unknown, invalid and rate-limited emails", async () => {
		const h = accountsHarness();
		expect(await (await h.call(route, { input: { email: "nobody@example.com" } })).json()).toEqual({
			sent: true,
		});
		expect(await (await h.call(route, { input: { email: "not-an-email" } })).json()).toEqual({
			sent: true,
		});
		expect(await (await h.call(route, { input: { email: "nobody@example.com" } })).json()).toEqual({
			sent: true,
		});
		expect(h.sent.map((m) => m.to)).toEqual(["nobody@example.com"]);
	});

	it("stops an IP after 10 links in an hour", async () => {
		const h = accountsHarness();
		for (let i = 0; i < 11; i++) {
			const res = await h.call(route, { input: { email: `b${i}@example.com` }, ip: "203.0.113.9" });
			expect(await res.json()).toEqual({ sent: true });
		}
		expect(h.sent).toHaveLength(10);
	});

	it("is 404 when accounts are off", async () => {
		const h = accountsHarness({ accounts: false });
		expect((await h.call(route, { input: { email: "a@b.co" } })).status).toBe(404);
		expect(h.sent).toHaveLength(0);
	});

	it("needs a same-site Origin", async () => {
		const h = accountsHarness();
		const res = await h.call(route, { input: { email: "a@b.co" }, origin: "https://evil.example" });
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Bad origin" });
		expect(h.sent).toHaveLength(0);
	});

	it("requests without an IP share one bucket of 30 an hour", async () => {
		const h = accountsHarness();
		for (let i = 0; i < 31; i++) {
			await h.call(route, { input: { email: `n${i}@example.com` }, ip: null });
		}
		expect(h.sent).toHaveLength(30);
	});

	it("stops at 1000 links an hour for the whole store and logs it", async () => {
		const hour = new Date().toISOString().slice(0, 13);
		const h = accountsHarness({ kv: { [`state:signInAll:${hour}`]: 1000 } });
		await h.call(route, { input: { email: "late@example.com" } });
		expect(h.sent).toHaveLength(0);
		expect(h.logs.some((l) => l.level === "warn" && l.msg.includes("hourly maximum"))).toBe(true);
	});

	it("two different buyers at the same moment both get links", async () => {
		const h = accountsHarness();
		await Promise.all([
			h.call(route, { input: { email: "one@example.com" } }),
			h.call(route, { input: { email: "two@example.com" } }),
			h.call(route, { input: { email: "three@example.com" } }),
		]);
		expect(h.sent.map((m) => m.to).sort()).toEqual([
			"one@example.com",
			"three@example.com",
			"two@example.com",
		]);
	});

	it("two requests at the same moment send one email", async () => {
		const h = accountsHarness();
		await Promise.all([
			h.call(route, { input: { email: "race@example.com" } }),
			h.call(route, { input: { email: "race@example.com" } }),
		]);
		expect(h.sent).toHaveLength(1);
	});
});
