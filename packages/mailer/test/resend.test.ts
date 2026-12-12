import { describe, expect, it } from "bun:test";
import { RESEND_API_URL, createResendMailer } from "../src/providers/resend";
import { MailerConfigError } from "../src/types";

describe("createResendMailer", () => {
	it("refuses to construct without a key or from address", () => {
		expect(() => createResendMailer({ apiKey: "", from: "a@b.co" })).toThrow(MailerConfigError);
		expect(() => createResendMailer({ apiKey: "re_test", from: "" })).toThrow(MailerConfigError);
	});

	it("POSTs to api.resend.com/emails with Bearer and the composed fields", async () => {
		let capturedUrl = "";
		let capturedAuth = "";
		let captured: Record<string, unknown> = {};
		const mailer = createResendMailer({
			apiKey: "re_test",
			from: "Shop <noreply@example.com>",
			fetch: async (url, init) => {
				capturedUrl = String(url);
				capturedAuth = new Headers(init?.headers).get("authorization") ?? "";
				captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				return new Response(JSON.stringify({ id: "email_123" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});
		const result = await mailer.send({
			to: "ada@example.com",
			subject: "Your order DSH-1",
			text: "Thanks",
			html: "<p>Thanks</p>",
			replyTo: "support@example.com",
			tags: { kind: "receipt" },
		});
		expect(result).toEqual({ ok: true, provider: "resend", id: "email_123" });
		expect(capturedUrl).toBe(RESEND_API_URL);
		expect(capturedAuth).toBe("Bearer re_test");
		expect(captured).toMatchObject({
			from: "Shop <noreply@example.com>",
			to: ["ada@example.com"],
			subject: "Your order DSH-1",
			text: "Thanks",
			html: "<p>Thanks</p>",
			reply_to: "support@example.com",
			tags: [{ name: "kind", value: "receipt" }],
		});
	});

	it("maps a Resend error body", async () => {
		const mailer = createResendMailer({
			apiKey: "re_test",
			from: "noreply@example.com",
			fetch: async () =>
				new Response(JSON.stringify({ message: "Invalid from" }), {
					status: 422,
					headers: { "Content-Type": "application/json" },
				}),
		});
		const result = await mailer.send({
			to: "ada@example.com",
			subject: "Hi",
			text: "Hi",
		});
		expect(result).toMatchObject({
			ok: false,
			provider: "resend",
			error: "Invalid from",
			status: 422,
			retryable: false,
		});
	});

	it("requires a recipient", async () => {
		const mailer = createResendMailer({
			apiKey: "re_test",
			from: "noreply@example.com",
			fetch: async () => new Response("no"),
		});
		const result = await mailer.send({ to: "  ", subject: "Hi", text: "Hi" });
		expect(result).toMatchObject({ ok: false, error: "A recipient is required." });
	});
});
