import { describe, expect, it } from "bun:test";
import {
	createNewsletterHandlerFromEnv,
	createNewsletterProviderFromEnv,
	isNewsletterConfigured,
} from "../src/env";

describe("createNewsletterProviderFromEnv", () => {
	it("returns null on a fresh install with empty env", () => {
		expect(createNewsletterProviderFromEnv({})).toBeNull();
		expect(isNewsletterConfigured({})).toBe(false);
	});

	it("builds GudLetter from GUDLETTER_FORM_ENDPOINT", () => {
		const provider = createNewsletterProviderFromEnv({
			GUDLETTER_FORM_ENDPOINT: "https://gudletter.com/f/abc",
		});
		expect(provider?.id).toBe("gudletter");
	});

	it("builds a webhook from NEWSLETTER_WEBHOOK_URL", () => {
		const provider = createNewsletterProviderFromEnv({
			NEWSLETTER_WEBHOOK_URL: "https://hooks.example.com/list",
		});
		expect(provider?.id).toBe("webhook");
	});

	it("prefers an explicit NEWSLETTER_PROVIDER", () => {
		const provider = createNewsletterProviderFromEnv({
			NEWSLETTER_PROVIDER: "webhook",
			NEWSLETTER_WEBHOOK_URL: "https://hooks.example.com/list",
			GUDLETTER_FORM_ENDPOINT: "https://gudletter.com/f/abc",
		});
		expect(provider?.id).toBe("webhook");
	});
});

describe("createNewsletterHandlerFromEnv", () => {
	it("does not 500 when env is empty", async () => {
		const handle = createNewsletterHandlerFromEnv({});
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "ada@example.com" }),
			}),
		);
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ ok: false, code: "not_configured" });
	});

	it("uses the webhook adapter when NEWSLETTER_WEBHOOK_URL is set", async () => {
		let captured = "";
		const handle = createNewsletterHandlerFromEnv(
			{ NEWSLETTER_WEBHOOK_URL: "https://hooks.example.com/list" },
			{
				fetch: async (url) => {
					captured = String(url);
					return new Response("ok", { status: 200 });
				},
			},
		);
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "ada@example.com" }),
			}),
		);
		expect(res.status).toBe(200);
		expect(captured).toBe("https://hooks.example.com/list");
	});
});
