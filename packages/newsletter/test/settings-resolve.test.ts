import { describe, expect, it } from "bun:test";
import { MISSING_ENCRYPTION_KEY_MESSAGE } from "../src/crypto";
import { createNewsletterHandlerFromResolved, resolveNewsletterProvider } from "../src/resolve";
import { SETTINGS_DOCUMENT_ID, applySettingsPatch, toPublicSettings } from "../src/settings";

function memoryStore(initial?: Record<string, Record<string, unknown>>) {
	const rows = new Map<string, Record<string, unknown>>(Object.entries(initial ?? {}));
	return {
		rows,
		async get(id: string) {
			return rows.get(id) ?? null;
		},
		async put(id: string, data: Record<string, unknown>) {
			rows.set(id, data);
		},
	};
}

const ENV_KEY = { DASHCOMMERCE_SECRET_KEY: "nl-unit-secret" };

describe("applySettingsPatch", () => {
	it("encrypts authHeader and masks on read", async () => {
		const applied = await applySettingsPatch(
			null,
			{
				provider: "webhook",
				webhookUrl: "https://hooks.example.com/list",
				authHeader: "tok_abcxyz4x9k",
				enabled: true,
			},
			ENV_KEY,
		);
		expect(applied.ok).toBe(true);
		if (!applied.ok) return;
		expect(applied.stored.authHeaderEnc).toBeDefined();
		expect(JSON.stringify(applied.stored)).not.toContain("tok_abcxyz4x9k");
		const pub = await toPublicSettings(applied.stored, ENV_KEY.DASHCOMMERCE_SECRET_KEY);
		expect(pub?.secrets.authHeader.hasSecret).toBe(true);
		expect(pub?.secrets.authHeader.preview).toBe("tok••••4x9k");
	});

	it("preserves secrets on a partial update", async () => {
		const first = await applySettingsPatch(
			null,
			{
				provider: "webhook",
				webhookUrl: "https://hooks.example.com/a",
				signingSecret: "sign_keep",
			},
			ENV_KEY,
		);
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		const second = await applySettingsPatch(
			first.stored,
			{ tags: "footer", signingSecret: "" },
			ENV_KEY,
		);
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.stored.signingSecretEnc).toBe(first.stored.signingSecretEnc);
		expect(second.stored.tags).toEqual(["footer"]);
	});

	it("fails closed when saving a secret without a key", async () => {
		const applied = await applySettingsPatch(null, { authHeader: "secret" }, {});
		expect(applied.ok).toBe(false);
		if (applied.ok) return;
		expect(applied.error).toBe(MISSING_ENCRYPTION_KEY_MESSAGE);
	});
});

describe("resolveNewsletterProvider", () => {
	it("uses admin GudLetter settings", async () => {
		const store = memoryStore();
		const applied = await applySettingsPatch(
			null,
			{ provider: "gudletter", formEndpoint: "https://gudletter.com/f/demo", enabled: true },
			ENV_KEY,
		);
		expect(applied.ok).toBe(true);
		if (!applied.ok) return;
		await store.put(SETTINGS_DOCUMENT_ID, applied.stored as unknown as Record<string, unknown>);
		const resolved = await resolveNewsletterProvider(store, ENV_KEY);
		expect(resolved.source).toBe("admin");
		expect(resolved.provider?.id).toBe("gudletter");
	});

	it("disables signup when admin enabled is false", async () => {
		const store = memoryStore();
		const applied = await applySettingsPatch(
			null,
			{
				provider: "gudletter",
				formEndpoint: "https://gudletter.com/f/demo",
				enabled: false,
			},
			ENV_KEY,
		);
		expect(applied.ok).toBe(true);
		if (!applied.ok) return;
		await store.put(SETTINGS_DOCUMENT_ID, applied.stored as unknown as Record<string, unknown>);
		const resolved = await resolveNewsletterProvider(store, {
			...ENV_KEY,
			GUDLETTER_FORM_ENDPOINT: "https://gudletter.com/f/env",
		});
		expect(resolved.disabled).toBe(true);
		expect(resolved.provider).toBeNull();
	});

	it("falls back to env when nothing is saved", async () => {
		const resolved = await resolveNewsletterProvider(null, {
			GUDLETTER_FORM_ENDPOINT: "https://gudletter.com/f/env",
		});
		expect(resolved.source).toBe("env");
		expect(resolved.provider?.id).toBe("gudletter");
	});

	it("createNewsletterHandlerFromResolved uses admin settings", async () => {
		const store = memoryStore();
		const applied = await applySettingsPatch(
			null,
			{
				provider: "webhook",
				webhookUrl: "https://hooks.example.com/list",
				enabled: true,
				tags: "footer",
			},
			ENV_KEY,
		);
		expect(applied.ok).toBe(true);
		if (!applied.ok) return;
		await store.put(SETTINGS_DOCUMENT_ID, applied.stored as unknown as Record<string, unknown>);
		let payload: Record<string, unknown> = {};
		const handle = await createNewsletterHandlerFromResolved(store, ENV_KEY, {
			fetch: async (_url, init) => {
				payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				return new Response("ok", { status: 200 });
			},
		});
		const res = await handle(
			new Request("https://shop.test/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "ada@example.com" }),
			}),
		);
		expect(res.status).toBe(200);
		expect(payload).toMatchObject({
			email: "ada@example.com",
			metadata: { tags: "footer" },
		});
	});
});
