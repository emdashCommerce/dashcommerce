import { describe, expect, it } from "bun:test";
import { handleNewsletterSubscribe, newsletterIsConfigured } from "../src/lib/newsletter";

describe("starter newsletter subscribe route", () => {
	it("answers 503 on a fresh install with no newsletter env", async () => {
		expect(newsletterIsConfigured({})).toBe(false);
		const res = await handleNewsletterSubscribe(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "ada@example.com" }),
			}),
			{},
		);
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ ok: false, code: "not_configured" });
	});

	it("subscribes through GUDLETTER_FORM_ENDPOINT", async () => {
		const originalFetch = globalThis.fetch;
		const calls: Array<{ method: string; url: string; body: string; headers: Headers }> = [];
		globalThis.fetch = (async (url, init) => {
			const method = (init?.method ?? "GET").toUpperCase();
			calls.push({
				method,
				url: String(url),
				body: String(init?.body ?? ""),
				headers: new Headers(init?.headers),
			});
			if (method === "GET") {
				return new Response(JSON.stringify({ token: "tok_1", fields: ["email"] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;
		try {
			const res = await handleNewsletterSubscribe(
				new Request("https://shop.test/api/newsletter/subscribe", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ email: "ada@example.com" }),
				}),
				{ GUDLETTER_FORM_ENDPOINT: "https://gudletter.com/f/demo" },
				{ sleep: async () => {} },
			);
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({
				ok: true,
				status: "subscribed",
			});
			expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
			expect(calls[0]?.url).toBe("https://gudletter.com/f/demo/json");
			expect(calls[1]?.url).toBe("https://gudletter.com/f/demo/json");
			expect(calls[1]?.headers.get("content-type")).toContain("application/json");
			expect(calls[1]?.headers.get("idempotency-key")).toBeTruthy();
			expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({
				email: "ada@example.com",
				token: "tok_1",
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("subscribes through NEWSLETTER_WEBHOOK_URL", async () => {
		const originalFetch = globalThis.fetch;
		let payload: Record<string, unknown> = {};
		globalThis.fetch = (async (_url, init) => {
			payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return new Response("ok", { status: 200 });
		}) as typeof fetch;
		try {
			const res = await handleNewsletterSubscribe(
				new Request("https://shop.test/api/newsletter/subscribe", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
				}),
				{ NEWSLETTER_WEBHOOK_URL: "https://hooks.example.com/list" },
			);
			expect(res.status).toBe(200);
			expect(payload).toMatchObject({
				email: "ada@example.com",
				name: "Ada",
				source: "footer",
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("uses admin-saved settings when storage is passed", async () => {
		const rows = new Map<string, Record<string, unknown>>([
			[
				"default",
				{
					enabled: true,
					provider: "webhook",
					formEndpoint: "",
					webhookUrl: "https://hooks.example.com/admin",
					tags: [],
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
		]);
		const storage = {
			async get(id: string) {
				return rows.get(id) ?? null;
			},
		};
		let captured = "";
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (url) => {
			captured = String(url);
			return new Response("ok", { status: 200 });
		}) as typeof fetch;
		try {
			const res = await handleNewsletterSubscribe(
				new Request("https://shop.test/api/newsletter/subscribe", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ email: "ada@example.com" }),
				}),
				{},
				{ storage },
			);
			expect(res.status).toBe(200);
			expect(captured).toBe("https://hooks.example.com/admin");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("validates email before calling the provider", async () => {
		const res = await handleNewsletterSubscribe(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "not-an-email" }),
			}),
			{ NEWSLETTER_WEBHOOK_URL: "https://hooks.example.com/list" },
		);
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ ok: false, code: "invalid_email" });
	});
});
