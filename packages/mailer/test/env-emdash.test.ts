import { describe, expect, it } from "bun:test";
import { asEmDashEmail, sendComposed } from "../src/emdash";
import { createMailerFromEnv } from "../src/env";
import { createConsoleMailer } from "../src/providers/console";
import { MailerConfigError } from "../src/types";

describe("createMailerFromEnv", () => {
	it("falls back to console in development with empty env", () => {
		const mailer = createMailerFromEnv({}, { isDev: true });
		expect(mailer.provider).toBe("console");
	});

	it("picks Resend from RESEND_API_KEY", async () => {
		let called = false;
		const mailer = createMailerFromEnv(
			{
				MAILER_PROVIDER: "resend",
				RESEND_API_KEY: "re_test",
				MAIL_FROM: "Shop <noreply@example.com>",
			},
			{
				fetch: async () => {
					called = true;
					return new Response(JSON.stringify({ id: "e1" }), { status: 200 });
				},
			},
		);
		expect(mailer.provider).toBe("resend");
		const result = await mailer.send({ to: "ada@example.com", subject: "Hi", text: "Hi" });
		expect(called).toBe(true);
		expect(result.ok).toBe(true);
	});

	it("picks Postmark from POSTMARK_SERVER_TOKEN when provider is unset", () => {
		const mailer = createMailerFromEnv({
			POSTMARK_SERVER_TOKEN: "pm_test",
			EMAIL_FROM: "noreply@example.com",
		});
		expect(mailer.provider).toBe("postmark");
	});

	it("falls back to console in dev when Resend is selected without a key", () => {
		const warnings: string[] = [];
		const mailer = createMailerFromEnv(
			{ MAILER_PROVIDER: "resend", MAIL_FROM: "a@b.co", NODE_ENV: "development" },
			{ isDev: true, log: (line) => warnings.push(line) },
		);
		expect(mailer.provider).toBe("console");
		expect(warnings.join(" ")).toMatch(/RESEND_API_KEY/);
	});

	it("throws in production when an explicit provider is missing keys", () => {
		expect(() =>
			createMailerFromEnv(
				{ MAILER_PROVIDER: "resend", MAIL_FROM: "a@b.co", NODE_ENV: "production" },
				{ isDev: false },
			),
		).toThrow(MailerConfigError);
	});

	it("falls back to console in production when nothing is configured", () => {
		const mailer = createMailerFromEnv({ NODE_ENV: "production" }, { isDev: false });
		expect(mailer.provider).toBe("console");
	});
});

describe("asEmDashEmail / sendComposed", () => {
	it("throws when the wrapped send fails, matching ctx.email.send", async () => {
		const mailer = createConsoleMailer();
		const email = asEmDashEmail({
			provider: "console",
			async send() {
				return { ok: false, error: "nope", provider: "console" };
			},
		});
		await expect(email.send({ to: "a@b.co", subject: "x", text: "x" })).rejects.toThrow("nope");

		const ok = asEmDashEmail(mailer);
		await ok.send({ to: "a@b.co", subject: "Receipt", text: "Thanks", html: "<p>Thanks</p>" });
	});

	it("sends a compose*() result unchanged", async () => {
		let subject = "";
		const result = await sendComposed(
			{
				provider: "console",
				async send(input) {
					subject = input.subject;
					return { ok: true, provider: "console", id: "1" };
				},
			},
			"ada@example.com",
			{ subject: "Your order DSH-1 from Demo", text: "Hi", html: "<p>Hi</p>" },
		);
		expect(result.ok).toBe(true);
		expect(subject).toBe("Your order DSH-1 from Demo");
	});
});
