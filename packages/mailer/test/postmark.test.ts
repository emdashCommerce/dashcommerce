import { describe, expect, it } from "bun:test";
import { POSTMARK_API_URL, createPostmarkMailer } from "../src/providers/postmark";

describe("createPostmarkMailer", () => {
	it("POSTs to api.postmarkapp.com/email with the server token", async () => {
		let capturedUrl = "";
		let capturedToken = "";
		let captured: Record<string, unknown> = {};
		const mailer = createPostmarkMailer({
			serverToken: "pm_test",
			from: "noreply@example.com",
			fetch: async (url, init) => {
				capturedUrl = String(url);
				capturedToken = new Headers(init?.headers).get("x-postmark-server-token") ?? "";
				captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				return new Response(JSON.stringify({ MessageID: "pm-1", ErrorCode: 0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});
		const result = await mailer.send({
			to: ["ada@example.com", "al@example.com"],
			subject: "Refund DSH-1",
			html: "<p>Refunded</p>",
			text: "Refunded",
		});
		expect(result).toEqual({ ok: true, provider: "postmark", id: "pm-1" });
		expect(capturedUrl).toBe(POSTMARK_API_URL);
		expect(capturedToken).toBe("pm_test");
		expect(captured).toMatchObject({
			From: "noreply@example.com",
			To: "ada@example.com,al@example.com",
			Subject: "Refund DSH-1",
			HtmlBody: "<p>Refunded</p>",
			TextBody: "Refunded",
			MessageStream: "outbound",
		});
	});

	it("maps Postmark's Message on error", async () => {
		const mailer = createPostmarkMailer({
			serverToken: "pm_test",
			from: "noreply@example.com",
			fetch: async () =>
				new Response(JSON.stringify({ ErrorCode: 300, Message: "Invalid email request" }), {
					status: 422,
					headers: { "Content-Type": "application/json" },
				}),
		});
		const result = await mailer.send({ to: "ada@example.com", subject: "Hi", text: "Hi" });
		expect(result).toMatchObject({
			ok: false,
			provider: "postmark",
			error: "Invalid email request",
			status: 422,
		});
	});
});
