import { describe, expect, it } from "bun:test";
import { createSesMailer } from "../src/providers/ses";

describe("createSesMailer", () => {
	it("signs the SES v2 SendEmail call with SigV4", async () => {
		let capturedUrl = "";
		let capturedAuth = "";
		let capturedAmzDate = "";
		let captured: Record<string, unknown> = {};
		const mailer = createSesMailer({
			accessKeyId: "AKIAEXAMPLE",
			secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
			region: "eu-west-1",
			from: "noreply@example.com",
			fetch: async (url, init) => {
				capturedUrl = String(url);
				const headers = new Headers(init?.headers);
				capturedAuth = headers.get("authorization") ?? "";
				capturedAmzDate = headers.get("x-amz-date") ?? "";
				captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				return new Response(JSON.stringify({ MessageId: "ses-1" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});
		const result = await mailer.send({
			to: "ada@example.com",
			subject: "Your order DSH-1",
			html: "<p>Thanks</p>",
			text: "Thanks",
		});
		expect(result).toEqual({ ok: true, provider: "ses", id: "ses-1" });
		expect(capturedUrl).toBe("https://email.eu-west-1.amazonaws.com/v2/email/outgoing-emails");
		expect(capturedAuth.startsWith("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/")).toBe(true);
		expect(capturedAuth).toContain("/eu-west-1/ses/aws4_request");
		expect(capturedAmzDate).toMatch(/^\d{8}T\d{6}Z$/);
		expect(captured).toMatchObject({
			FromEmailAddress: "noreply@example.com",
			Destination: { ToAddresses: ["ada@example.com"] },
			Content: {
				Simple: {
					Subject: { Data: "Your order DSH-1", Charset: "UTF-8" },
					Body: {
						Html: { Data: "<p>Thanks</p>", Charset: "UTF-8" },
						Text: { Data: "Thanks", Charset: "UTF-8" },
					},
				},
			},
		});
	});

	it("maps a SES error message", async () => {
		const mailer = createSesMailer({
			accessKeyId: "AKIAEXAMPLE",
			secretAccessKey: "secret",
			from: "noreply@example.com",
			fetch: async () =>
				new Response(JSON.stringify({ message: "Email address is not verified." }), {
					status: 400,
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
			provider: "ses",
			error: "Email address is not verified.",
			status: 400,
		});
	});
});
