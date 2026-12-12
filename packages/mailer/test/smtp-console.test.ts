import { describe, expect, it } from "bun:test";
import { createConsoleMailer } from "../src/providers/console";
import { type SmtpTransport, createSmtpMailer } from "../src/providers/smtp";
import { MailerConfigError } from "../src/types";

describe("createConsoleMailer", () => {
	it("logs the message and returns an id without calling the network", async () => {
		const lines: string[] = [];
		const mailer = createConsoleMailer({
			from: "dev@localhost",
			log: (line) => lines.push(line),
		});
		const result = await mailer.send({
			to: "ada@example.com",
			subject: "Receipt DSH-1",
			text: "Thanks for your order.",
		});
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.provider).toBe("console");
			expect(result.id?.startsWith("console-")).toBe(true);
		}
		expect(lines.join("\n")).toContain("to=ada@example.com");
		expect(lines.join("\n")).toContain("subject=Receipt DSH-1");
		expect(lines.join("\n")).toContain("Thanks for your order.");
	});
});

describe("createSmtpMailer", () => {
	it("refuses to construct without a URL, host, or injected transport", () => {
		expect(() => createSmtpMailer({ from: "a@b.co" })).toThrow(MailerConfigError);
	});

	it("sends through the injected transport (no nodemailer needed)", async () => {
		let captured: Record<string, unknown> = {};
		const transport: SmtpTransport = {
			async sendMail(mail) {
				captured = mail as unknown as Record<string, unknown>;
				return { messageId: "<smtp-1@localhost>" };
			},
		};
		const mailer = createSmtpMailer({
			from: "Shop <noreply@example.com>",
			transport,
		});
		const result = await mailer.send({
			to: "ada@example.com",
			subject: "Dunning",
			text: "Please update your card.",
			html: "<p>Please update your card.</p>",
			replyTo: "billing@example.com",
		});
		expect(result).toEqual({ ok: true, provider: "smtp", id: "<smtp-1@localhost>" });
		expect(captured).toMatchObject({
			from: "Shop <noreply@example.com>",
			to: "ada@example.com",
			subject: "Dunning",
			text: "Please update your card.",
			html: "<p>Please update your card.</p>",
			replyTo: "billing@example.com",
		});
	});

	it("maps a transport throw to a retryable failure", async () => {
		const mailer = createSmtpMailer({
			from: "noreply@example.com",
			transport: {
				async sendMail() {
					throw new Error("ECONNREFUSED");
				},
			},
		});
		const result = await mailer.send({ to: "ada@example.com", subject: "Hi", text: "Hi" });
		expect(result).toMatchObject({
			ok: false,
			provider: "smtp",
			error: "ECONNREFUSED",
			retryable: true,
		});
	});
});
