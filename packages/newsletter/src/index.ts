/**
 * @dashcommerce/newsletter
 *
 * Transport-agnostic newsletter subscription. Default adapter is GudLetter;
 * `createWebhookProvider` POSTs `{ email, name?, source?, metadata? }` to any
 * HTTPS endpoint (Buttondown, ConvertKit, Mailchimp, a custom worker).
 */

export type {
	FetchLike,
	NewsletterProvider,
	ProviderHttpOptions,
	SubscribeFailure,
	SubscribeInput,
	SubscribeResult,
	SubscribeStatus,
	SubscribeSuccess,
} from "./types";

export {
	HONEYPOT_FIELDS,
	isHoneypotFilled,
	normalizeEmail,
	normalizeName,
	normalizeSource,
} from "./validate";

export {
	createNewsletterHandler,
	NOT_CONFIGURED_MESSAGE,
	type NewsletterHandlerOptions,
} from "./handler";

export {
	createNewsletterHandlerFromEnv,
	createNewsletterProviderFromEnv,
	isNewsletterConfigured,
	type CreateFromEnvOptions,
	type NewsletterEnv,
} from "./env";

export {
	createGudLetterProvider,
	GUDLETTER_API_BASE,
	GUDLETTER_FORM_MIN_DELAY_MS,
	GudLetterConfigError,
	normalizeGudLetterFormJsonUrl,
	parseRetryAfterMs,
	type GudLetterProviderOptions,
} from "./providers/gudletter";

export {
	createWebhookProvider,
	WebhookConfigError,
	type WebhookProviderOptions,
} from "./providers/webhook";
