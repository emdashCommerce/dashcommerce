import {
	type Mailer,
	MailerConfigError,
	type SendEmailInput,
	type SendEmailResult,
	addresses,
	requireFrom,
} from "../types";

export interface SmtpTransport {
	sendMail(mail: {
		from: string;
		to: string | string[];
		subject: string;
		text?: string;
		html?: string;
		cc?: string | string[];
		bcc?: string | string[];
		replyTo?: string | string[];
		headers?: Record<string, string>;
	}): Promise<{ messageId?: string }>;
}

export interface SmtpMailerOptions {
	from: string;
	/** `smtp://user:pass@host:587` or `smtps://…`. */
	url?: string;
	host?: string;
	port?: number;
	secure?: boolean;
	user?: string;
	pass?: string;
	/** Injected in tests; otherwise a dynamic `nodemailer` import. */
	transport?: SmtpTransport;
}

function asList(value: string | readonly string[] | undefined): string | string[] | undefined {
	const list = addresses(value);
	if (list.length === 0) return undefined;
	return list.length === 1 ? list[0] : list;
}

async function loadNodemailerTransport(options: SmtpMailerOptions): Promise<SmtpTransport> {
	let nodemailer: { createTransport: (opts: unknown) => SmtpTransport };
	try {
		nodemailer = (await import("nodemailer")) as unknown as {
			createTransport: (opts: unknown) => SmtpTransport;
		};
	} catch {
		throw new MailerConfigError(
			"SMTP needs the optional `nodemailer` package (Node only; it does not run on Cloudflare Workers). Install it with `npm install nodemailer`, or use Resend, Postmark, or SES.",
		);
	}
	const createTransport =
		typeof nodemailer.createTransport === "function"
			? nodemailer.createTransport
			: (
					nodemailer as unknown as {
						default: { createTransport: typeof nodemailer.createTransport };
					}
				).default.createTransport;
	if (options.url) {
		return createTransport(options.url);
	}
	if (!options.host) {
		throw new MailerConfigError("SMTP needs SMTP_URL or SMTP_HOST.");
	}
	return createTransport({
		host: options.host,
		port: options.port ?? (options.secure ? 465 : 587),
		secure: options.secure ?? false,
		auth: options.user ? { user: options.user, pass: options.pass } : undefined,
	});
}

export function createSmtpMailer(options: SmtpMailerOptions): Mailer {
	const fromDefault = requireFrom(options.from, "SMTP");
	if (!options.transport && !options.url && !options.host) {
		throw new MailerConfigError("SMTP needs SMTP_URL or SMTP_HOST.");
	}

	let transportPromise: Promise<SmtpTransport> | undefined;

	return {
		provider: "smtp",
		async send(input: SendEmailInput): Promise<SendEmailResult> {
			const to = asList(input.to);
			if (!to) {
				return { ok: false, error: "A recipient is required.", provider: "smtp" };
			}
			if (!input.subject.trim()) {
				return { ok: false, error: "A subject is required.", provider: "smtp" };
			}
			try {
				transportPromise ??= options.transport
					? Promise.resolve(options.transport)
					: loadNodemailerTransport(options);
				const transport = await transportPromise;
				const info = await transport.sendMail({
					from: input.from?.trim() || fromDefault,
					to,
					subject: input.subject,
					...(input.text ? { text: input.text } : {}),
					...(input.html ? { html: input.html } : {}),
					...(asList(input.cc) ? { cc: asList(input.cc) as string | string[] } : {}),
					...(asList(input.bcc) ? { bcc: asList(input.bcc) as string | string[] } : {}),
					...(asList(input.replyTo) ? { replyTo: asList(input.replyTo) as string | string[] } : {}),
					...(input.headers ? { headers: input.headers } : {}),
				});
				return { ok: true, provider: "smtp", id: info.messageId };
			} catch (err) {
				if (err instanceof MailerConfigError) {
					return { ok: false, error: err.message, provider: "smtp" };
				}
				return {
					ok: false,
					error: err instanceof Error ? err.message : "SMTP send failed.",
					provider: "smtp",
					retryable: true,
				};
			}
		},
	};
}
