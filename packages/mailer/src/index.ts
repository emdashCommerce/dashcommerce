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
	type CreateMailerFromEnvOptions,
	type MailerEnv,
} from "./env";

export { signAwsRequest, type SigV4Input } from "./aws-sigv4";
