import { describe, expect, it } from "bun:test";
import { MISSING_ENCRYPTION_KEY_MESSAGE } from "../src/crypto";
import { resolveMailer } from "../src/resolve";
import {
	SETTINGS_DOCUMENT_ID,
	applySettingsPatch,
	loadStoredSettings,
	toPublicSettings,
} from "../src/settings";
import { memoryStore } from "./helpers";

const ENV_KEY = { DASHCOMMERCE_SECRET_KEY: "unit-test-secret" };

describe("applySettingsPatch", () => {
	it("encrypts a new API key and masks it on read", async () => {
		const applied = await applySettingsPatch(
			null,
			{ provider: "resend", fromEmail: "Shop <noreply@example.com>", apiKey: "re_live_abcxyz4x9k" },
			ENV_KEY,
		);
		expect(applied.ok).toBe(true);
		if (!applied.ok) return;
		expect(applied.stored.apiKeyEnc).toBeDefined();
		expect(JSON.stringify(applied.stored)).not.toContain("re_live_abcxyz4x9k");
		const pub = await toPublicSettings(applied.stored, ENV_KEY.DASHCOMMERCE_SECRET_KEY);
		expect(pub?.secrets.apiKey).toEqual({ hasSecret: true, preview: "re_••••4x9k" });
		expect(pub?.fromEmail).toBe("noreply@example.com");
		expect(pub?.fromName).toBe("Shop");
	});

	it("preserves the encrypted secret when the patch omits it", async () => {
		const first = await applySettingsPatch(
			null,
			{ provider: "resend", fromEmail: "a@b.co", apiKey: "re_live_keepme99" },
			ENV_KEY,
		);
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		const second = await applySettingsPatch(
			first.stored,
			{ fromName: "Shop", apiKey: "re_••••me99" },
			ENV_KEY,
		);
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.stored.apiKeyEnc).toBe(first.stored.apiKeyEnc);
		expect(second.stored.fromName).toBe("Shop");
	});

	it("fails closed when saving a secret without an encryption key", async () => {
		const applied = await applySettingsPatch(
			null,
			{ provider: "resend", apiKey: "re_live_nope" },
			{},
		);
		expect(applied.ok).toBe(false);
		if (applied.ok) return;
		expect(applied.error).toBe(MISSING_ENCRYPTION_KEY_MESSAGE);
	});

	it("saves non-secret fields without an encryption key", async () => {
		const applied = await applySettingsPatch(
			null,
			{ provider: "console", fromName: "Shop", fromEmail: "noreply@example.com" },
			{},
		);
		expect(applied.ok).toBe(true);
	});
});

describe("resolveMailer", () => {
	it("uses admin config when a document is saved", async () => {
		const store = memoryStore();
		const applied = await applySettingsPatch(
			null,
			{
				provider: "resend",
				fromEmail: "noreply@example.com",
				apiKey: "re_test",
			},
			ENV_KEY,
		);
		expect(applied.ok).toBe(true);
		if (!applied.ok) return;
		await store.put(SETTINGS_DOCUMENT_ID, applied.stored as unknown as Record<string, unknown>);

		let called = false;
		const resolved = await resolveMailer(
			store,
			{ ...ENV_KEY, NODE_ENV: "production" },
			{
				isDev: false,
				fetch: async () => {
					called = true;
					return new Response(JSON.stringify({ id: "e1" }), { status: 200 });
				},
			},
		);
		expect(resolved.source).toBe("admin");
		expect(resolved.provider).toBe("resend");
		const result = await resolved.mailer.send({ to: "ada@example.com", subject: "Hi", text: "Hi" });
		expect(called).toBe(true);
		expect(result.ok).toBe(true);
	});

	it("falls back to env when nothing is saved", async () => {
		const resolved = await resolveMailer(null, {
			MAILER_PROVIDER: "resend",
			RESEND_API_KEY: "re_env",
			MAIL_FROM: "a@b.co",
		});
		expect(resolved.source).toBe("env");
		expect(resolved.provider).toBe("resend");
		expect(resolved.env.configured).toBe(true);
	});

	it("falls back to console when nothing is configured", async () => {
		const resolved = await resolveMailer(memoryStore(), {}, { isDev: true });
		expect(resolved.source).toBe("console");
		expect(resolved.provider).toBe("console");
	});

	it("loadStoredSettings reads from ctx.storage.settings", async () => {
		const inner = memoryStore();
		const applied = await applySettingsPatch(
			null,
			{ provider: "console", fromEmail: "a@b.co" },
			{},
		);
		expect(applied.ok).toBe(true);
		if (!applied.ok) return;
		await inner.put(SETTINGS_DOCUMENT_ID, applied.stored as unknown as Record<string, unknown>);
		const loaded = await loadStoredSettings({ settings: inner });
		expect(loaded?.provider).toBe("console");
	});
});
