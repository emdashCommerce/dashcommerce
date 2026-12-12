import {
	type FetchLike,
	type HttpMailerOptions,
	type Mailer,
	MailerConfigError,
	type SendEmailInput,
	type SendEmailResult,
	addresses,
	requireFrom,
} from "../types";

export const RESEND_API_URL = "https://api.resend.com/emails";

export interface ResendMailerOptions extends HttpMailerOptions {
	apiKey: string;
}

function defaultFetch(): FetchLike {
	return (input, init) => fetch(input, init);
}

export function createResendMailer(options: ResendMailerOptions): Mailer {
	const apiKey = options.apiKey.trim();
	if (!apiKey) {
		throw new MailerConfigError("Resend needs RESEND_API_KEY.");
	}
	const fromDefault = requireFrom(options.from, "Resend");
	const http = options.fetch ?? defaultFetch();

	return {
		provider: "resend",
		async send(input: SendEmailInput): Promise<SendEmailResult> {
			const to = addresses(input.to);
			if (to.length === 0) {
				return { ok: false, error: "A recipient is required.", provider: "resend" };
			}
			if (!input.subject.trim()) {
				return { ok: false, error: "A subject is required.", provider: "resend" };
			}

			const payload: Record<string, unknown> = {
				from: input.from?.trim() || fromDefault,
				to,
				subject: input.subject,
			};
			if (input.html) payload.html = input.html;
			if (input.text) payload.text = input.text;
			const cc = addresses(input.cc);
			if (cc.length) payload.cc = cc;
			const bcc = addresses(input.bcc);
			if (bcc.length) payload.bcc = bcc;
			const replyTo = addresses(input.replyTo);
			if (replyTo.length) payload.reply_to = replyTo.length === 1 ? replyTo[0] : replyTo;
			if (input.headers) payload.headers = input.headers;
			if (input.tags) {
				payload.tags = Object.entries(input.tags).map(([name, value]) => ({ name, value }));
			}

			try {
				const res = await http(RESEND_API_URL, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${apiKey}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(payload),
				});
				const text = await res.text();
				let body: Record<string, unknown> = {};
				try {
					body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
				} catch {
					body = { message: text };
				}
				if (!res.ok) {
					const message =
						(typeof body.message === "string" && body.message) ||
						(typeof body.error === "string" && body.error) ||
						"Resend refused the send.";
					return {
						ok: false,
						error: message,
						provider: "resend",
						status: res.status,
						retryable: res.status >= 500,
					};
				}
				return {
					ok: true,
					provider: "resend",
					id: typeof body.id === "string" ? body.id : undefined,
				};
			} catch (err) {
				return {
					ok: false,
					error: err instanceof Error ? err.message : "Resend request failed.",
					provider: "resend",
					retryable: true,
				};
			}
		},
	};
}
