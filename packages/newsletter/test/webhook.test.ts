import { describe, expect, it } from "bun:test";
import { WebhookConfigError, createWebhookProvider } from "../src/providers/webhook";

describe("createWebhookProvider", () => {
	it("refuses a missing or non-http URL", () => {
		expect(() => createWebhookProvider({ url: "" })).toThrow(WebhookConfigError);
		expect(() => createWebhookProvider({ url: "ftp://x" })).toThrow(WebhookConfigError);
	});

	it("POSTs { email, name, source, metadata } with optional bearer and custom header", async () => {
		let capturedUrl = "";
		let capturedHeaders: Headers | undefined;
		let capturedBody: Record<string, unknown> = {};
		const provider = createWebhookProvider({
			url: "https://hooks.example.com/subscribe",
			bearerToken: "bt_123",
			headerName: "X-Kit-Key",
			headerValue: "kit_abc",
			fetch: async (url, init) => {
				capturedUrl = String(url);
				capturedHeaders = new Headers(init?.headers);
				capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				return new Response("ok", { status: 202 });
			},
		});

		const result = await provider.subscribe({
			email: "Ada@Example.com",
			name: "Ada",
			source: "footer",
			metadata: { list: "launch" },
		});

		expect(result.ok).toBe(true);
		expect(capturedUrl).toBe("https://hooks.example.com/subscribe");
		expect(capturedHeaders?.get("authorization")).toBe("Bearer bt_123");
		expect(capturedHeaders?.get("x-kit-key")).toBe("kit_abc");
		expect(capturedBody).toEqual({
			email: "ada@example.com",
			name: "Ada",
			source: "footer",
			metadata: { list: "launch" },
		});
	});

	it("surfaces a provider error body on non-2xx", async () => {
		const provider = createWebhookProvider({
			url: "https://hooks.example.com/subscribe",
			fetch: async () =>
				new Response(JSON.stringify({ error: "list closed" }), {
					status: 422,
					headers: { "Content-Type": "application/json" },
				}),
		});
		const result = await provider.subscribe({ email: "ada@example.com" });
		expect(result).toMatchObject({
			ok: false,
			code: "provider_error",
			error: "list closed",
			status: 422,
			retryable: false,
		});
	});

	it("marks 5xx as retryable", async () => {
		const provider = createWebhookProvider({
			url: "https://hooks.example.com/subscribe",
			fetch: async () => new Response("down", { status: 503 }),
		});
		const result = await provider.subscribe({ email: "ada@example.com" });
		expect(result).toMatchObject({ ok: false, retryable: true, status: 503 });
	});
});
