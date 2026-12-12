import { signAwsRequest } from "../aws-sigv4";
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

export interface SesMailerOptions extends HttpMailerOptions {
	accessKeyId: string;
	secretAccessKey: string;
	sessionToken?: string;
	region?: string;
	configurationSet?: string;
}

function defaultFetch(): FetchLike {
	return (input, init) => fetch(input, init);
}

function sesEndpoint(region: string): string {
	return `https://email.${region}.amazonaws.com/v2/email/outgoing-emails`;
}

export function createSesMailer(options: SesMailerOptions): Mailer {
	const accessKeyId = options.accessKeyId.trim();
	const secretAccessKey = options.secretAccessKey.trim();
	if (!accessKeyId || !secretAccessKey) {
		throw new MailerConfigError(
			"Amazon SES needs AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (or SES_ACCESS_KEY_ID / SES_SECRET_ACCESS_KEY).",
		);
	}
	const fromDefault = requireFrom(options.from, "Amazon SES");
	const region = (options.region?.trim() || "us-east-1").toLowerCase();
	const http = options.fetch ?? defaultFetch();
	const sessionToken = options.sessionToken?.trim() || undefined;
	const configurationSet = options.configurationSet?.trim() || undefined;
	const url = sesEndpoint(region);

	return {
		provider: "ses",
		async send(input: SendEmailInput): Promise<SendEmailResult> {
			const to = addresses(input.to);
			if (to.length === 0) {
				return { ok: false, error: "A recipient is required.", provider: "ses" };
			}
			if (!input.subject.trim()) {
				return { ok: false, error: "A subject is required.", provider: "ses" };
			}

			const bodyContent: Record<string, unknown> = {};
			if (input.html) bodyContent.Html = { Data: input.html, Charset: "UTF-8" };
			if (input.text) bodyContent.Text = { Data: input.text, Charset: "UTF-8" };
			if (!bodyContent.Html && !bodyContent.Text) {
				return { ok: false, error: "HTML or text body is required.", provider: "ses" };
			}

			const payload: Record<string, unknown> = {
				FromEmailAddress: input.from?.trim() || fromDefault,
				Destination: {
					ToAddresses: to,
					...(addresses(input.cc).length ? { CcAddresses: addresses(input.cc) } : {}),
					...(addresses(input.bcc).length ? { BccAddresses: addresses(input.bcc) } : {}),
				},
				Content: {
					Simple: {
						Subject: { Data: input.subject, Charset: "UTF-8" },
						Body: bodyContent,
						...(input.headers
							? {
									Headers: Object.entries(input.headers).map(([Name, Value]) => ({ Name, Value })),
								}
							: {}),
					},
				},
			};
			const replyTo = addresses(input.replyTo);
			if (replyTo.length) payload.ReplyToAddresses = replyTo;
			if (configurationSet) payload.ConfigurationSetName = configurationSet;

			const body = JSON.stringify(payload);
			try {
				const signed = await signAwsRequest({
					method: "POST",
					url,
					region,
					service: "ses",
					accessKeyId,
					secretAccessKey,
					sessionToken,
					body,
				});
				const headers: Record<string, string> = {
					...signed,
					"Content-Type": "application/json",
				};
				const res = await http(url, { method: "POST", headers, body });
				const text = await res.text();
				let parsed: Record<string, unknown> = {};
				try {
					parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
				} catch {
					parsed = { message: text };
				}
				if (!res.ok) {
					const message =
						(typeof parsed.message === "string" && parsed.message) ||
						(typeof parsed.Message === "string" && parsed.Message) ||
						"Amazon SES refused the send.";
					return {
						ok: false,
						error: message,
						provider: "ses",
						status: res.status,
						retryable: res.status >= 500,
					};
				}
				return {
					ok: true,
					provider: "ses",
					id: typeof parsed.MessageId === "string" ? parsed.MessageId : undefined,
				};
			} catch (err) {
				return {
					ok: false,
					error: err instanceof Error ? err.message : "Amazon SES request failed.",
					provider: "ses",
					retryable: true,
				};
			}
		},
	};
}
