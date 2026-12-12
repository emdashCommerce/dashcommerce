/**
 * Transport-agnostic transactional email. Shape matches what
 * `@dashcommerce/core` composers return (`{ subject, text, html }`) and what
 * EmDash's `ctx.email.send({ to, subject, text, html })` accepts.
 */

export type MailerProviderId = "resend" | "postmark" | "ses" | "smtp" | "console";

/** Same fields DashCommerce's `compose*()` helpers return. */
export interface ComposedEmail {
	subject: string;
	text: string;
	html: string;
}

export interface SendEmailInput {
	to: string | readonly string[];
	from?: string;
	subject: string;
	text?: string;
	html?: string;
	replyTo?: string | readonly string[];
	cc?: string | readonly string[];
	bcc?: string | readonly string[];
	headers?: Record<string, string>;
	tags?: Record<string, string>;
}

export interface SendEmailSuccess {
	ok: true;
	id?: string;
	provider: MailerProviderId;
}

export interface SendEmailFailure {
	ok: false;
	error: string;
	provider: MailerProviderId;
	retryable?: boolean;
	status?: number;
}

export type SendEmailResult = SendEmailSuccess | SendEmailFailure;

export interface Mailer {
	readonly provider: MailerProviderId;
	send(input: SendEmailInput): Promise<SendEmailResult>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface HttpMailerOptions {
	fetch?: FetchLike;
	from: string;
}

export class MailerConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MailerConfigError";
	}
}

export function addresses(value: string | readonly string[] | undefined): string[] {
	if (value === undefined) return [];
	return (typeof value === "string" ? [value] : [...value])
		.map((item) => item.trim())
		.filter(Boolean);
}

export function requireFrom(from: string | undefined, provider: string): string {
	const next = from?.trim();
	if (!next) {
		throw new MailerConfigError(
			`${provider} needs MAIL_FROM (or EMAIL_FROM), for example "Shop <noreply@example.com>".`,
		);
	}
	return next;
}
