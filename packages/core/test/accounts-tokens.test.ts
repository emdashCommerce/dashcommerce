import { describe, expect, it } from "bun:test";
import { accountsEnabled, hashToken, newToken, normalizeEmail } from "../src/accounts/tokens";
import { validateSettingsKey as validateSetting } from "../src/settings/schema";
import { makeRouteContext } from "./helpers/route-harness";

const ctxWithKv = (kv: Record<string, unknown>) => makeRouteContext(kv).ctx;

describe("account tokens", () => {
	it("makes unguessable tokens and stable hashes", async () => {
		const a = newToken();
		const b = newToken();
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(a).not.toBe(b);
		expect(await hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
		expect(await hashToken(a)).toBe(await hashToken(a));
	});

	it("normalizes emails", () => {
		expect(normalizeEmail("  Bob@Example.COM ")).toBe("bob@example.com");
	});

	it("accounts are off unless the setting is exactly true", async () => {
		expect(await accountsEnabled(ctxWithKv({}))).toBe(false);
		expect(await accountsEnabled(ctxWithKv({ "settings:customerAccountsEnabled": "true" }))).toBe(
			false,
		);
		expect(await accountsEnabled(ctxWithKv({ "settings:customerAccountsEnabled": true }))).toBe(
			true,
		);
	});

	it("the setting takes booleans only", () => {
		expect(validateSetting("customerAccountsEnabled", true)).toMatchObject({ ok: true });
		expect(validateSetting("customerAccountsEnabled", "yes")).toMatchObject({ ok: false });
	});
});
