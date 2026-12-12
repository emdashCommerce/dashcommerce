import { createConsoleMailer } from "./providers/console";
import { createPostmarkMailer } from "./providers/postmark";
import { createResendMailer } from "./providers/resend";
import { createSesMailer } from "./providers/ses";
import { createSmtpMailer } from "./providers/smtp";
import type { FetchLike, Mailer, MailerProviderId } from "./types";
import { MailerConfigError } from "./types";

export interface MailerEnv {
	MAILER_PROVIDER?: string;
	MAIL_FROM?: string;
	EMAIL_FROM?: string;
	MAILER_FROM?: string;
	RESEND_API_KEY?: string;
	POSTMARK_SERVER_TOKEN?: string;
	POSTMARK_API_TOKEN?: string;
	POSTMARK_MESSAGE_STREAM?: string;
	AWS_ACCESS_KEY_ID?: string;
	AWS_SECRET_ACCESS_KEY?: string;
	AWS_SESSION_TOKEN?: string;
	AWS_REGION?: string;
	SES_ACCESS_KEY_ID?: string;
	SES_SECRET_ACCESS_KEY?: string;
	SES_REGION?: string;
	SES_CONFIGURATION_SET?: string;
	SMTP_URL?: string;
	SMTP_HOST?: string;
	SMTP_PORT?: string;
	SMTP_USER?: string;
	SMTP_PASS?: string;
	SMTP_SECURE?: string;
	NODE_ENV?: string;
	[key: string]: string | undefined;
}

export interface CreateMailerFromEnvOptions {
	fetch?: FetchLike;
	/** Override NODE_ENV detection. */
	isDev?: boolean;
	log?: (line: string) => void;
}

function trim(value: string | undefined): string | undefined {
	const next = value?.trim();
	return next ? next : undefined;
}

export function fromAddress(env: MailerEnv): string | undefined {
	return trim(env.MAIL_FROM) ?? trim(env.EMAIL_FROM) ?? trim(env.MAILER_FROM);
}

export function detectProvider(env: MailerEnv): MailerProviderId | undefined {
	const explicit = trim(env.MAILER_PROVIDER)?.toLowerCase();
	if (
		explicit === "resend" ||
		explicit === "postmark" ||
		explicit === "ses" ||
		explicit === "smtp" ||
		explicit === "console"
	) {
		return explicit;
	}
	if (trim(env.RESEND_API_KEY)) return "resend";
	if (trim(env.POSTMARK_SERVER_TOKEN) || trim(env.POSTMARK_API_TOKEN)) return "postmark";
	if (
		(trim(env.AWS_ACCESS_KEY_ID) || trim(env.SES_ACCESS_KEY_ID)) &&
		(trim(env.AWS_SECRET_ACCESS_KEY) || trim(env.SES_SECRET_ACCESS_KEY))
	) {
		return "ses";
	}
	if (trim(env.SMTP_URL) || trim(env.SMTP_HOST)) return "smtp";
	return undefined;
}

function isDevelopment(env: MailerEnv, options: CreateMailerFromEnvOptions): boolean {
	if (options.isDev !== undefined) return options.isDev;
	const nodeEnv = trim(env.NODE_ENV)?.toLowerCase();
	return nodeEnv !== "production";
}

function buildProvider(
	id: MailerProviderId,
	env: MailerEnv,
	options: CreateMailerFromEnvOptions,
	from: string | undefined,
): Mailer {
	switch (id) {
		case "resend":
			return createResendMailer({
				apiKey: trim(env.RESEND_API_KEY) ?? "",
				from: from ?? "",
				fetch: options.fetch,
			});
		case "postmark":
			return createPostmarkMailer({
				serverToken: trim(env.POSTMARK_SERVER_TOKEN) ?? trim(env.POSTMARK_API_TOKEN) ?? "",
				from: from ?? "",
				messageStream: trim(env.POSTMARK_MESSAGE_STREAM),
				fetch: options.fetch,
			});
		case "ses":
			return createSesMailer({
				accessKeyId: trim(env.SES_ACCESS_KEY_ID) ?? trim(env.AWS_ACCESS_KEY_ID) ?? "",
				secretAccessKey: trim(env.SES_SECRET_ACCESS_KEY) ?? trim(env.AWS_SECRET_ACCESS_KEY) ?? "",
				sessionToken: trim(env.AWS_SESSION_TOKEN),
				region: trim(env.SES_REGION) ?? trim(env.AWS_REGION),
				configurationSet: trim(env.SES_CONFIGURATION_SET),
				from: from ?? "",
				fetch: options.fetch,
			});
		case "smtp":
			return createSmtpMailer({
				from: from ?? "",
				url: trim(env.SMTP_URL),
				host: trim(env.SMTP_HOST),
				port: trim(env.SMTP_PORT) ? Number(env.SMTP_PORT) : undefined,
				user: trim(env.SMTP_USER),
				pass: trim(env.SMTP_PASS),
				secure: trim(env.SMTP_SECURE) === "true" || trim(env.SMTP_SECURE) === "1",
			});
		case "console":
			return createConsoleMailer({ from, log: options.log });
	}
}

/**
 * Pick a mailer from env. Missing credentials fall back to the console
 * transport in development. In production an explicit `MAILER_PROVIDER`
 * with missing keys throws; an unset provider falls back to console so a
 * fresh install still boots.
 */
export function createMailerFromEnv(
	env: MailerEnv = {},
	options: CreateMailerFromEnvOptions = {},
): Mailer {
	const from = fromAddress(env);
	const id = detectProvider(env) ?? "console";
	const dev = isDevelopment(env, options);

	try {
		return buildProvider(id, env, options, from);
	} catch (err) {
		if (err instanceof MailerConfigError && (dev || id === "console")) {
			options.log?.(`[dashcommerce/mailer] ${err.message} Falling back to the console transport.`);
			return createConsoleMailer({ from, log: options.log });
		}
		throw err;
	}
}

export interface MailerEnvStatus {
	provider: MailerProviderId | undefined;
	from: string | undefined;
	hasResendKey: boolean;
	hasPostmarkToken: boolean;
	hasSesKeys: boolean;
	hasSmtp: boolean;
	configured: boolean;
}

/** What env vars would select, without constructing a mailer. */
export function inspectMailerEnv(env: MailerEnv = {}): MailerEnvStatus {
	const provider = detectProvider(env);
	const from = fromAddress(env);
	const hasResendKey = Boolean(trim(env.RESEND_API_KEY));
	const hasPostmarkToken = Boolean(trim(env.POSTMARK_SERVER_TOKEN) || trim(env.POSTMARK_API_TOKEN));
	const hasSesKeys = Boolean(
		(trim(env.AWS_ACCESS_KEY_ID) || trim(env.SES_ACCESS_KEY_ID)) &&
			(trim(env.AWS_SECRET_ACCESS_KEY) || trim(env.SES_SECRET_ACCESS_KEY)),
	);
	const hasSmtp = Boolean(trim(env.SMTP_URL) || trim(env.SMTP_HOST));
	return {
		provider,
		from,
		hasResendKey,
		hasPostmarkToken,
		hasSesKeys,
		hasSmtp,
		configured: Boolean(provider && provider !== "console"),
	};
}
