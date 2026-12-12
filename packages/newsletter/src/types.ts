/**
 * Transport-agnostic newsletter subscription. Adapters (GudLetter, webhook,
 * a custom provider) implement `NewsletterProvider.subscribe`.
 */

export type SubscribeStatus = "subscribed" | "pending_confirmation" | "already_subscribed";

export interface SubscribeInput {
	email: string;
	name?: string;
	source?: string;
	metadata?: Record<string, string>;
	/**
	 * GudLetter form token from `GET /f/<id>/json`. When set, the provider
	 * POSTs immediately (the client already waited out the anti-bot delay).
	 */
	token?: string;
}

export interface SubscribeSuccess {
	ok: true;
	status: SubscribeStatus;
	message: string;
	id?: string;
}

export interface SubscribeFailure {
	ok: false;
	error: string;
	code: "invalid_email" | "not_configured" | "provider_error" | "rejected" | "spam";
	retryable?: boolean;
	status?: number;
	/** Parsed from `Retry-After` on 429. */
	retryAfterMs?: number;
}

export type SubscribeResult = SubscribeSuccess | SubscribeFailure;

export interface NewsletterProvider {
	readonly id: string;
	subscribe(input: SubscribeInput): Promise<SubscribeResult>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ProviderHttpOptions {
	/** Override for tests. Defaults to global `fetch`. */
	fetch?: FetchLike;
}
