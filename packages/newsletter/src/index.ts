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
	inspectNewsletterEnv,
	type CreateFromEnvOptions,
	type NewsletterEnv,
	type NewsletterEnvStatus,
} from "./env";

export {
	createGudLetterProvider,
	handshakeGudLetterForm,
	GUDLETTER_API_BASE,
	GUDLETTER_FORM_MIN_DELAY_MS,
	GudLetterConfigError,
	normalizeGudLetterFormJsonUrl,
	parseRetryAfterMs,
	type GudLetterProviderOptions,
} from "./providers/gudletter";

export {
	createWebhookProvider,
	validateWebhookUrl,
	WebhookConfigError,
	type WebhookProviderOptions,
} from "./providers/webhook";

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
	resolveNewsletterProvider,
	createNewsletterHandlerFromResolved,
	testNewsletterConnection,
	type NewsletterSource,
	type ResolveNewsletterOptions,
	type ResolvedNewsletter,
} from "./resolve";

export {
	SETTINGS_COLLECTION,
	SETTINGS_DOCUMENT_ID,
	NEWSLETTER_PROVIDERS,
	SECRET_FIELDS,
	loadStoredSettings,
	saveStoredSettings,
	applySettingsPatch,
	toPublicSettings,
	type NewsletterStorage,
	type StoredNewsletterSettings,
	type PublicNewsletterSettings,
	type NewsletterSettingsPatch,
	type NewsletterProviderId,
	type SecretPreview,
} from "./settings";

export {
	newsletter,
	NEWSLETTER_PLUGIN_ID,
	NEWSLETTER_VERSION,
	type NewsletterPluginOptions,
} from "./plugin";
