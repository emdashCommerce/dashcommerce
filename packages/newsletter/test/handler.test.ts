import { describe, expect, it } from "bun:test";
import { NOT_CONFIGURED_MESSAGE, createNewsletterHandler } from "../src/handler";
import type { NewsletterProvider, SubscribeResult } from "../src/types";

function provider(impl: NewsletterProvider["subscribe"]): NewsletterProvider {
	return { id: "test", subscribe: impl };
}

describe("createNewsletterHandler", () => {
	it("answers 503 with a dev-friendly message when no provider is configured", async () => {
		const handle = createNewsletterHandler({ provider: null });
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "ada@example.com" }),
			}),
		);
		expect(res.status).toBe(503);
		const body = (await res.json()) as { ok: boolean; error: string; code: string };
		expect(body).toEqual({
			ok: false,
			error: NOT_CONFIGURED_MESSAGE,
			code: "not_configured",
		});
	});

	it("validates email and never calls the provider", async () => {
		let called = false;
		const handle = createNewsletterHandler({
			provider: provider(async () => {
				called = true;
				return { ok: true, status: "subscribed", message: "ok" };
			}),
		});
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "nope" }),
			}),
		);
		expect(res.status).toBe(400);
		expect(called).toBe(false);
		expect(await res.json()).toMatchObject({ ok: false, code: "invalid_email" });
	});

	it("swallows a filled honeypot as a fake success", async () => {
		let called = false;
		const handle = createNewsletterHandler({
			provider: provider(async () => {
				called = true;
				return { ok: true, status: "subscribed", message: "ok" };
			}),
		});
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "ada@example.com", website: "https://spam.test" }),
			}),
		);
		expect(res.status).toBe(200);
		expect(called).toBe(false);
		expect(await res.json()).toMatchObject({ ok: true, status: "subscribed" });
	});

	it("forwards JSON email, name, source and metadata", async () => {
		let captured: Parameters<NewsletterProvider["subscribe"]>[0] | undefined;
		const handle = createNewsletterHandler({
			provider: provider(async (input) => {
				captured = input;
				return { ok: true, status: "subscribed", message: "You're subscribed." };
			}),
			source: "website",
		});
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					email: "Ada@Example.com",
					name: "Ada",
					source: "footer",
					metadata: { shop: "demo" },
					token: "client_tok",
				}),
			}),
		);
		expect(res.status).toBe(200);
		expect(captured).toEqual({
			email: "ada@example.com",
			name: "Ada",
			source: "footer",
			metadata: { shop: "demo" },
			token: "client_tok",
		});
	});

	it("parses a classic form post and redirects back with ?newsletter=", async () => {
		const handle = createNewsletterHandler({
			provider: provider(
				async (): Promise<SubscribeResult> => ({
					ok: true,
					status: "pending_confirmation",
					message: "Check your inbox",
				}),
			),
		});
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Referer: "https://shop.test/?x=1",
				},
				body: "email=ada%40example.com",
			}),
		);
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe("https://shop.test/?x=1&newsletter=pending");
	});

	it("returns JSON for a form post that asks for JSON", async () => {
		const handle = createNewsletterHandler({
			provider: provider(async () => ({
				ok: true,
				status: "subscribed",
				message: "You're subscribed.",
			})),
		});
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json",
				},
				body: "email=ada%40example.com",
			}),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ ok: true, status: "subscribed" });
	});

	it("maps a thrown provider error to 502, not 500", async () => {
		const handle = createNewsletterHandler({
			provider: provider(async () => {
				throw new Error("boom");
			}),
		});
		const res = await handle(
			new Request("https://shop.test/api/newsletter/subscribe", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "ada@example.com" }),
			}),
		);
		expect(res.status).toBe(502);
		expect(await res.json()).toMatchObject({ ok: false, code: "provider_error", error: "boom" });
	});

	it("rejects non-POST", async () => {
		const handle = createNewsletterHandler({ provider: null });
		const res = await handle(new Request("https://shop.test/api/newsletter/subscribe"));
		expect(res.status).toBe(405);
	});
});
