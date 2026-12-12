import { resolveEncryptionSecret } from "./crypto";
import {
	type CreateMailerFromEnvOptions,
	type MailerEnv,
	type MailerEnvStatus,
	createMailerFromEnv,
	detectProvider,
	fromAddress,
	inspectMailerEnv,
} from "./env";
import { createConsoleMailer } from "./providers/console";
import {
	type DecryptedMailerSecrets,
	type MailerStorage,
	type PublicMailerSettings,
	decryptStoredSecrets,
	formatFromAddress,
	loadStoredSettings,
	toPublicSettings,
} from "./settings";
import type { Mailer, MailerProviderId } from "./types";

export type MailerSource = "admin" | "env" | "console";

export interface ResolveMailerOptions extends CreateMailerFromEnvOptions {
	encryptionSecret?: string;
}

export interface ResolvedMailer {
	mailer: Mailer;
	source: MailerSource;
	provider: MailerProviderId;
	from: string | undefined;
	admin: PublicMailerSettings | null;
	env: MailerEnvStatus;
	encryption: { ready: boolean; envVar: string | null };
}

function overlayEnv(
	env: MailerEnv,
	admin: {
		provider: MailerProviderId;
		fromName: string;
		fromEmail: string;
		messageStream: string;
		region: string;
		configurationSet: string;
		host: string;
		port: number | null;
		user: string;
		secure: boolean;
	},
	secrets: DecryptedMailerSecrets,
): MailerEnv {
	const next: MailerEnv = { ...env };
	next.MAILER_PROVIDER = admin.provider;
	const from = formatFromAddress(admin.fromName, admin.fromEmail);
	if (from) next.MAIL_FROM = from;
	if (secrets.apiKey) next.RESEND_API_KEY = secrets.apiKey;
	if (secrets.serverToken) next.POSTMARK_SERVER_TOKEN = secrets.serverToken;
	if (admin.messageStream) next.POSTMARK_MESSAGE_STREAM = admin.messageStream;
	if (secrets.accessKeyId) {
		next.SES_ACCESS_KEY_ID = secrets.accessKeyId;
		next.AWS_ACCESS_KEY_ID = secrets.accessKeyId;
	}
	if (secrets.secretAccessKey) {
		next.SES_SECRET_ACCESS_KEY = secrets.secretAccessKey;
		next.AWS_SECRET_ACCESS_KEY = secrets.secretAccessKey;
	}
	if (admin.region) {
		next.SES_REGION = admin.region;
		next.AWS_REGION = admin.region;
	}
	if (admin.configurationSet) next.SES_CONFIGURATION_SET = admin.configurationSet;
	if (secrets.smtpUrl) next.SMTP_URL = secrets.smtpUrl;
	if (admin.host) next.SMTP_HOST = admin.host;
	if (admin.port != null) next.SMTP_PORT = String(admin.port);
	if (admin.user) next.SMTP_USER = admin.user;
	if (secrets.pass) next.SMTP_PASS = secrets.pass;
	if (admin.secure) next.SMTP_SECURE = "true";
	return next;
}

function sourceOf(mailer: Mailer, usedAdmin: boolean, env: MailerEnv): MailerSource {
	if (usedAdmin) return "admin";
	const detected = detectProvider(env);
	if (detected && detected !== "console" && mailer.provider !== "console") return "env";
	if (mailer.provider !== "console") return "env";
	return "console";
}

/**
 * Build a mailer from admin-saved settings, falling back to env vars, then
 * the console transport. Pass `ctx.storage` (or `ctx.storage.settings`).
 */
export async function resolveMailer(
	storage: MailerStorage | null | undefined,
	env: MailerEnv = {},
	options: ResolveMailerOptions = {},
): Promise<ResolvedMailer> {
	const encryption = options.encryptionSecret
		? { secret: options.encryptionSecret, envVar: "DASHCOMMERCE_SECRET_KEY" as const }
		: resolveEncryptionSecret(env);
	const stored = await loadStoredSettings(storage);
	const adminPublic = await toPublicSettings(stored, encryption?.secret ?? null);
	const envStatus = inspectMailerEnv(env);

	let usedAdmin = false;
	let mailer: Mailer | undefined;
	if (stored) {
		try {
			const secrets = await decryptStoredSecrets(stored, encryption?.secret ?? null);
			const overlaid = overlayEnv(env, stored, secrets);
			mailer = createMailerFromEnv(overlaid, options);
			usedAdmin = true;
		} catch {
			mailer = undefined;
		}
	}

	if (!mailer) {
		mailer = createMailerFromEnv(env, options);
		usedAdmin = false;
	}

	const source = sourceOf(mailer, usedAdmin, env);
	return {
		mailer,
		source,
		provider: mailer.provider,
		from:
			(stored && formatFromAddress(stored.fromName, stored.fromEmail)) ||
			fromAddress(env) ||
			undefined,
		admin: adminPublic,
		env: envStatus,
		encryption: {
			ready: Boolean(encryption),
			envVar: encryption?.envVar ?? null,
		},
	};
}

/** Convenience: console mailer when resolve is unavailable. */
export function fallbackConsoleMailer(log?: (line: string) => void): Mailer {
	return createConsoleMailer({ log });
}
