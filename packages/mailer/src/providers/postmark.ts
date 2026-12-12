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

export const POSTMARK_API_URL = "https://api.postmarkapp.com/email";

export interface PostmarkMailerOptions extends HttpMailerOptions {
	serverToken: string;
	messageStream?: string;
}

function defaultFetch(): FetchLike {
	return (input, init) => fetch(input, init);
}

function join(value: string | readonly string[] | undefined): string | undefined {
	const list = addresses(value);
	return list.length ? list.join(",") : undefined;
}

export function createPostmarkMailer(options: PostmarkMailerOptions): Mailer {
	const serverToken = options.serverToken.trim();
	if (!serverToken) {
		throw new MailerConfigError("Postmark needs POSTMARK_SERVER_TOKEN.");
	}
	const fromDefault = requireFrom(options.from, "Postmark");
	const http = options.fetch ?? defaultFetch();
	const stream = options.messageStream?.trim() || "outbound";

	return {
		provider: "postmark",
		async send(input: SendEmailInput): Promise<SendEmailResult> {
			const to = join(input.to);
			if (!to) {
				return { ok: false, error: "A recipient is required.", provider: "postmark" };
			}
			if (!input.subject.trim()) {
				return { ok: false, error: "A subject is required.", provider: "postmark" };
			}

			const payload: Record<string, unknown> = {
				From: input.from?.trim() || fromDefault,
				To: to,
				Subject: input.subject,
				MessageStream: stream,
			};
			if (input.html) payload.HtmlBody = input.html;
			if (input.text) payload.TextBody = input.text;
			const cc = join(input.cc);
			if (cc) payload.Cc = cc;
			const bcc = join(input.bcc);
			if (bcc) payload.Bcc = bcc;
			const replyTo = join(input.replyTo);
			if (replyTo) payload.ReplyTo = replyTo;
			if (input.headers) {
				payload.Headers = Object.entries(input.headers).map(([Name, Value]) => ({ Name, Value }));
			}
			if (input.tags) {
				const first = Object.values(input.tags)[0];
				if (first) payload.Tag = first;
			}

			try {
				const res = await http(POSTMARK_API_URL, {
					method: "POST",
					headers: {
						Accept: "application/json",
						"Content-Type": "application/json",
						"X-Postmark-Server-Token": serverToken,
					},
					body: JSON.stringify(payload),
				});
				const text = await res.text();
				let body: Record<string, unknown> = {};
				try {
					body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
				} catch {
					body = { Message: text };
				}
				if (!res.ok) {
					const message =
						(typeof body.Message === "string" && body.Message) ||
						(typeof body.message === "string" && body.message) ||
						"Postmark refused the send.";
					return {
						ok: false,
						error: message,
						provider: "postmark",
						status: res.status,
						retryable: res.status >= 500,
					};
				}
				return {
					ok: true,
					provider: "postmark",
					id: typeof body.MessageID === "string" ? body.MessageID : undefined,
				};
			} catch (err) {
				return {
					ok: false,
					error: err instanceof Error ? err.message : "Postmark request failed.",
					provider: "postmark",
					retryable: true,
				};
			}
		},
	};
}
