/**
 * @dashcommerce/mailer
 *
 * Transport-agnostic transactional email. Adapters speak HTTP (`fetch`) except
 * SMTP, which optionally uses `nodemailer` on Node. Plug a mailer into
 * `@dashcommerce/core`'s `compose*()` helpers or wrap it as EmDash's
 * `ctx.email` with `asEmDashEmail`.
 */

export type {
	ComposedEmail,
	FetchLike,
	HttpMailerOptions,
	Mailer,
	MailerProviderId,
	SendEmailFailure,
	SendEmailInput,
	SendEmailResult,
	SendEmailSuccess,
} from "./types";
export { MailerConfigError, addresses, requireFrom } from "./types";

export { createResendMailer, RESEND_API_URL, type ResendMailerOptions } from "./providers/resend";
export {
	createPostmarkMailer,
	POSTMARK_API_URL,
	type PostmarkMailerOptions,
} from "./providers/postmark";
export { createSesMailer, type SesMailerOptions } from "./providers/ses";
export {
	createSmtpMailer,
	type SmtpMailerOptions,
	type SmtpTransport,
} from "./providers/smtp";
export { createConsoleMailer, type ConsoleMailerOptions } from "./providers/console";

export {
	asEmDashEmail,
	sendComposed,
	type EmDashEmail,
	type EmDashEmailSendInput,
} from "./emdash";

export {
	createMailerFromEnv,
	inspectMailerEnv,
	fromAddress,
	detectProvider,
	type CreateMailerFromEnvOptions,
	type MailerEnv,
	type MailerEnvStatus,
} from "./env";

export { signAwsRequest, type SigV4Input } from "./aws-sigv4";

export {
	encryptSecret,
	decryptSecret,
	maskSecret,
	shouldPreserveSecret,
	resolveEncryptionSecret,
	ENCRYPTION_ENV_VARS,
	MISSING_ENCRYPTION_KEY_MESSAGE,
	SecretCryptoError,
} from "./crypto";

export {
	resolveMailer,
	fallbackConsoleMailer,
	type MailerSource,
	type ResolveMailerOptions,
	type ResolvedMailer,
} from "./resolve";

export {
	SETTINGS_COLLECTION,
	SETTINGS_DOCUMENT_ID,
	MAILER_PROVIDERS,
	SECRET_FIELDS,
	loadStoredSettings,
	saveStoredSettings,
	applySettingsPatch,
	toPublicSettings,
	formatFromAddress,
	parseFromAddress,
	type MailerStorage,
	type StoredMailerSettings,
	type PublicMailerSettings,
	type MailerSettingsPatch,
	type SecretPreview,
} from "./settings";

export { mailer, MAILER_PLUGIN_ID, MAILER_VERSION, type MailerPluginOptions } from "./plugin";
