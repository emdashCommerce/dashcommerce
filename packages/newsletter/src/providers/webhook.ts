import type {
	FetchLike,
	NewsletterProvider,
	ProviderHttpOptions,
	SubscribeInput,
	SubscribeResult,
} from "../types";
import { normalizeEmail, normalizeName, normalizeSource } from "../validate";

export class WebhookConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WebhookConfigError";
	}
}

export interface WebhookProviderOptions extends ProviderHttpOptions {
	url: string;
	/** Sent as `Authorization: Bearer <token>`. */
	bearerToken?: string;
	/** Extra header name, paired with `headerValue`. */
	headerName?: string;
	headerValue?: string;
}

function defaultFetch(): FetchLike {
	return (input, init) => fetch(input, init);
}

export function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:";
	} catch {
		return false;
	}
}

export function validateWebhookUrl(
	value: string,
): { ok: true; url: string } | { ok: false; error: string } {
	const trimmed = value.trim();
	if (!trimmed) {
		return { ok: false, error: "Enter an https webhook URL." };
	}
	if (!isHttpUrl(trimmed)) {
		return {
			ok: false,
			error: "Webhook URL must be http(s), for example https://hooks.example.com/list.",
		};
	}
	return { ok: true, url: trimmed };
}

export function createWebhookProvider(options: WebhookProviderOptions): NewsletterProvider {
	const url = options.url.trim();
	if (!url || !isHttpUrl(url)) {
		throw new WebhookConfigError(
			"NEWSLETTER_WEBHOOK_URL must be an http(s) URL that accepts POST { email, name?, source?, metadata? }.",
		);
	}

	const http = options.fetch ?? defaultFetch();
	const bearer = options.bearerToken?.trim() || undefined;
	const headerName = options.headerName?.trim() || undefined;
	const headerValue = options.headerValue?.trim() || undefined;

	return {
		id: "webhook",
		async subscribe(input: SubscribeInput): Promise<SubscribeResult> {
			const email = normalizeEmail(input.email);
			if (!email) {
				return { ok: false, error: "Enter a valid email address.", code: "invalid_email" };
			}

			const payload: Record<string, unknown> = { email };
			const name = normalizeName(input.name);
			if (name) payload.name = name;
			const source = normalizeSource(input.source);
			if (source) payload.source = source;
			if (input.metadata && Object.keys(input.metadata).length > 0) {
				payload.metadata = input.metadata;
			}

			const headers: Record<string, string> = {
				"Content-Type": "application/json",
				Accept: "application/json",
			};
			if (bearer) headers.Authorization = `Bearer ${bearer}`;
			if (headerName && headerValue) headers[headerName] = headerValue;

			try {
				const res = await http(url, {
					method: "POST",
					headers,
					body: JSON.stringify(payload),
				});
				if (res.ok || res.status === 202) {
					return {
						ok: true,
						status: "subscribed",
						message: "You're subscribed.",
					};
				}
				let detail = "";
				try {
					const text = await res.text();
					if (text) {
						const parsed: unknown = JSON.parse(text);
						if (parsed && typeof parsed === "object" && "error" in parsed) {
							const err = (parsed as { error?: unknown }).error;
							if (typeof err === "string") detail = err;
						} else if (parsed && typeof parsed === "object" && "message" in parsed) {
							const msg = (parsed as { message?: unknown }).message;
							if (typeof msg === "string") detail = msg;
						}
					}
				} catch {
					// ignore parse errors
				}
				return {
					ok: false,
					error: detail || "Newsletter signup failed. Try again in a moment.",
					code: "provider_error",
					retryable: res.status >= 500,
					status: res.status,
				};
			} catch (err) {
				return {
					ok: false,
					error:
						err instanceof Error ? err.message : "Newsletter signup failed. Try again in a moment.",
					code: "provider_error",
					retryable: true,
				};
			}
		},
	};
}
