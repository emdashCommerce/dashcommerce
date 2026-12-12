import { resolveEncryptionSecret } from "./crypto";
import {
	type CreateFromEnvOptions,
	type NewsletterEnv,
	type NewsletterEnvStatus,
	createNewsletterProviderFromEnv,
	inspectNewsletterEnv,
} from "./env";
import {
	NOT_CONFIGURED_MESSAGE,
	type NewsletterHandlerOptions,
	createNewsletterHandler,
} from "./handler";
import { handshakeGudLetterForm } from "./providers/gudletter";
import { validateWebhookUrl } from "./providers/webhook";
import {
	type NewsletterStorage,
	type PublicNewsletterSettings,
	decryptStoredSecrets,
	loadStoredSettings,
	toPublicSettings,
} from "./settings";
import type { NewsletterProvider } from "./types";

export type NewsletterSource = "admin" | "env" | "none";

export interface ResolveNewsletterOptions extends CreateFromEnvOptions {
	encryptionSecret?: string;
}

export interface ResolvedNewsletter {
	provider: NewsletterProvider | null;
	source: NewsletterSource;
	disabled: boolean;
	admin: PublicNewsletterSettings | null;
	env: NewsletterEnvStatus;
	encryption: { ready: boolean; envVar: string | null };
}

function overlayEnv(
	env: NewsletterEnv,
	admin: {
		enabled: boolean;
		provider: "gudletter" | "webhook";
		formEndpoint: string;
		webhookUrl: string;
	},
	secrets: { authHeader?: string; signingSecret?: string },
): NewsletterEnv {
	const next: NewsletterEnv = { ...env };
	next.NEWSLETTER_PROVIDER = admin.provider;
	if (admin.formEndpoint) next.GUDLETTER_FORM_ENDPOINT = admin.formEndpoint;
	if (admin.webhookUrl) next.NEWSLETTER_WEBHOOK_URL = admin.webhookUrl;
	if (secrets.authHeader) {
		next.NEWSLETTER_WEBHOOK_BEARER = secrets.authHeader.replace(/^Bearer\s+/i, "");
	}
	if (secrets.signingSecret) {
		next.NEWSLETTER_WEBHOOK_HEADER = next.NEWSLETTER_WEBHOOK_HEADER || "X-Webhook-Secret";
		next.NEWSLETTER_WEBHOOK_HEADER_VALUE = secrets.signingSecret;
	}
	return next;
}

function wrapTags(provider: NewsletterProvider, tags: string[]): NewsletterProvider {
	if (tags.length === 0) return provider;
	return {
		id: provider.id,
		async subscribe(input) {
			const metadata = { ...input.metadata };
			if (!metadata.tags) metadata.tags = tags.join(",");
			return provider.subscribe({ ...input, metadata });
		},
	};
}

/**
 * Admin-saved settings first (when enabled), then env vars. Pass
 * `ctx.storage` or `ctx.storage.settings`.
 */
export async function resolveNewsletterProvider(
	storage: NewsletterStorage | null | undefined,
	env: NewsletterEnv = {},
	options: ResolveNewsletterOptions = {},
): Promise<ResolvedNewsletter> {
	const encryption = options.encryptionSecret
		? { secret: options.encryptionSecret, envVar: "DASHCOMMERCE_SECRET_KEY" as const }
		: resolveEncryptionSecret(env);
	const stored = await loadStoredSettings(storage);
	const admin = await toPublicSettings(stored, encryption?.secret ?? null);
	const envStatus = inspectNewsletterEnv(env);
	const encryptionStatus = {
		ready: Boolean(encryption),
		envVar: encryption?.envVar ?? null,
	};

	if (stored && stored.enabled === false) {
		return {
			provider: null,
			source: "admin",
			disabled: true,
			admin,
			env: envStatus,
			encryption: encryptionStatus,
		};
	}

	if (stored) {
		try {
			const secrets = await decryptStoredSecrets(stored, encryption?.secret ?? null);
			const overlaid = overlayEnv(env, stored, secrets);
			const provider = createNewsletterProviderFromEnv(overlaid, options);
			if (provider) {
				return {
					provider: wrapTags(provider, stored.tags),
					source: "admin",
					disabled: false,
					admin,
					env: envStatus,
					encryption: encryptionStatus,
				};
			}
		} catch {
			/* fall through to env */
		}
	}

	const fromEnv = createNewsletterProviderFromEnv(env, options);
	return {
		provider: fromEnv,
		source: fromEnv ? "env" : "none",
		disabled: false,
		admin,
		env: envStatus,
		encryption: encryptionStatus,
	};
}

export async function createNewsletterHandlerFromResolved(
	storage: NewsletterStorage | null | undefined,
	env: NewsletterEnv = {},
	options: ResolveNewsletterOptions = {},
): Promise<(request: Request) => Promise<Response>> {
	const resolved = await resolveNewsletterProvider(storage, env, options);
	const handlerOptions: NewsletterHandlerOptions = {
		provider: resolved.provider,
		source: options.source ?? "website",
		redirectOnFormPost: options.redirectOnFormPost,
	};
	if (options.notConfiguredMessage) {
		handlerOptions.notConfiguredMessage = options.notConfiguredMessage;
	} else if (resolved.disabled) {
		handlerOptions.notConfiguredMessage = "Newsletter signup is turned off in admin settings.";
	}
	return createNewsletterHandler(handlerOptions);
}

export async function testNewsletterConnection(
	storage: NewsletterStorage | null | undefined,
	env: NewsletterEnv = {},
	options: ResolveNewsletterOptions = {},
): Promise<{ ok: boolean; error?: string; provider?: string; message?: string }> {
	const resolved = await resolveNewsletterProvider(storage, env, options);
	if (resolved.disabled) {
		return { ok: false, error: "Newsletter signup is turned off." };
	}
	const providerId = resolved.admin?.provider ?? resolved.env.provider;
	const formEndpoint = resolved.admin?.formEndpoint || resolved.env.formEndpoint;
	const webhookUrl = resolved.admin?.webhookUrl || resolved.env.webhookUrl;

	if (providerId === "webhook" || (!providerId && webhookUrl && !formEndpoint)) {
		const url = webhookUrl ?? "";
		const valid = validateWebhookUrl(url);
		if (!valid.ok) return { ok: false, error: valid.error, provider: "webhook" };
		return {
			ok: true,
			provider: "webhook",
			message: "Webhook URL is valid. Subscribe requests will POST { email } to this endpoint.",
		};
	}

	if (!formEndpoint) {
		return {
			ok: false,
			error: NOT_CONFIGURED_MESSAGE,
		};
	}

	const handshake = await handshakeGudLetterForm(formEndpoint, options.fetch);
	if (!handshake.ok) {
		return { ok: false, error: handshake.error, provider: "gudletter" };
	}
	return {
		ok: true,
		provider: "gudletter",
		message: "GudLetter form issued a token. The endpoint is reachable.",
	};
}

export { NOT_CONFIGURED_MESSAGE };
