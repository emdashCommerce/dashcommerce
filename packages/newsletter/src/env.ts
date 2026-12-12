import { type NewsletterHandlerOptions, createNewsletterHandler } from "./handler";
import { GudLetterConfigError, createGudLetterProvider } from "./providers/gudletter";
import { WebhookConfigError, createWebhookProvider } from "./providers/webhook";
import type { FetchLike, NewsletterProvider } from "./types";

export interface NewsletterEnv {
	GUDLETTER_FORM_ENDPOINT?: string;
	GUDLETTER_API_KEY?: string;
	GUDLETTER_PUBLICATION_ID?: string;
	NEWSLETTER_WEBHOOK_URL?: string;
	NEWSLETTER_WEBHOOK_BEARER?: string;
	NEWSLETTER_WEBHOOK_TOKEN?: string;
	NEWSLETTER_WEBHOOK_HEADER?: string;
	NEWSLETTER_WEBHOOK_HEADER_VALUE?: string;
	NEWSLETTER_PROVIDER?: string;
	[key: string]: string | undefined;
}

export interface CreateFromEnvOptions {
	fetch?: FetchLike;
	source?: string;
	notConfiguredMessage?: string;
	redirectOnFormPost?: boolean;
	sleep?: (ms: number) => Promise<void>;
	minFormDelayMs?: number;
}

function trim(value: string | undefined): string | undefined {
	const next = value?.trim();
	return next ? next : undefined;
}

/**
 * Build a provider from env. Returns `null` when nothing is configured so
 * a fresh install can still boot.
 */
export function createNewsletterProviderFromEnv(
	env: NewsletterEnv = {},
	options: Pick<CreateFromEnvOptions, "fetch" | "sleep" | "minFormDelayMs"> = {},
): NewsletterProvider | null {
	const provider = trim(env.NEWSLETTER_PROVIDER)?.toLowerCase();
	const formEndpoint = trim(env.GUDLETTER_FORM_ENDPOINT);
	const webhookUrl = trim(env.NEWSLETTER_WEBHOOK_URL);
	const publicationId = trim(env.GUDLETTER_PUBLICATION_ID);
	const apiKey = trim(env.GUDLETTER_API_KEY);

	const useWebhook =
		provider === "webhook" || (!provider && webhookUrl && !formEndpoint && !publicationId);
	const useGudLetter =
		provider === "gudletter" ||
		(!provider && !useWebhook && (formEndpoint || (publicationId && apiKey)));

	try {
		if (useWebhook) {
			if (!webhookUrl) return null;
			return createWebhookProvider({
				url: webhookUrl,
				bearerToken: trim(env.NEWSLETTER_WEBHOOK_BEARER) ?? trim(env.NEWSLETTER_WEBHOOK_TOKEN),
				headerName: trim(env.NEWSLETTER_WEBHOOK_HEADER),
				headerValue: trim(env.NEWSLETTER_WEBHOOK_HEADER_VALUE),
				fetch: options.fetch,
			});
		}
		if (useGudLetter) {
			if (!formEndpoint && !(publicationId && apiKey)) return null;
			return createGudLetterProvider({
				formEndpoint,
				apiKey,
				publicationId,
				fetch: options.fetch,
				sleep: options.sleep,
				minFormDelayMs: options.minFormDelayMs,
			});
		}
	} catch (err) {
		if (err instanceof GudLetterConfigError || err instanceof WebhookConfigError) {
			return null;
		}
		throw err;
	}
	return null;
}

export function isNewsletterConfigured(env: NewsletterEnv = {}): boolean {
	return createNewsletterProviderFromEnv(env) !== null;
}

export interface NewsletterEnvStatus {
	provider: "gudletter" | "webhook" | undefined;
	formEndpoint: string | undefined;
	webhookUrl: string | undefined;
	configured: boolean;
}

export function inspectNewsletterEnv(env: NewsletterEnv = {}): NewsletterEnvStatus {
	const provider = trim(env.NEWSLETTER_PROVIDER)?.toLowerCase();
	const formEndpoint = trim(env.GUDLETTER_FORM_ENDPOINT);
	const webhookUrl = trim(env.NEWSLETTER_WEBHOOK_URL);
	const explicit = provider === "webhook" || provider === "gudletter" ? provider : undefined;
	const inferred: NewsletterEnvStatus["provider"] = explicit
		? explicit
		: webhookUrl && !formEndpoint
			? "webhook"
			: formEndpoint || (trim(env.GUDLETTER_PUBLICATION_ID) && trim(env.GUDLETTER_API_KEY))
				? "gudletter"
				: undefined;
	return {
		provider: inferred,
		formEndpoint,
		webhookUrl,
		configured: createNewsletterProviderFromEnv(env) !== null,
	};
}

export function createNewsletterHandlerFromEnv(
	env: NewsletterEnv = {},
	options: CreateFromEnvOptions = {},
): (request: Request) => Promise<Response> {
	const handlerOptions: NewsletterHandlerOptions = {
		provider: createNewsletterProviderFromEnv(env, options),
		source: options.source ?? "website",
		redirectOnFormPost: options.redirectOnFormPost,
	};
	if (options.notConfiguredMessage) {
		handlerOptions.notConfiguredMessage = options.notConfiguredMessage;
	}
	return createNewsletterHandler(handlerOptions);
}
