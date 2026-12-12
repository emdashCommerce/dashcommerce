import type {
	FetchLike,
	NewsletterProvider,
	ProviderHttpOptions,
	SubscribeInput,
	SubscribeResult,
	SubscribeStatus,
} from "../types";
import { normalizeEmail, normalizeName } from "../validate";

export const GUDLETTER_API_BASE = "https://gudletter.com/api/v1";

/** GudLetter refuses a form POST issued sooner than this after the token GET. */
export const GUDLETTER_FORM_MIN_DELAY_MS = 2000;

export class GudLetterConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GudLetterConfigError";
	}
}

export interface GudLetterProviderOptions extends ProviderHttpOptions {
	/**
	 * Public form URL (`https://gudletter.com/f/<id>` or `…/f/<id>/json`),
	 * or an API URL such as `/api/v1/publications/<id>/contacts` or
	 * `/api/v1/subscriptions`.
	 */
	formEndpoint?: string;
	/** Bearer key (`gl_live_…`). Needed for the authenticated contacts/subscriptions API. */
	apiKey?: string;
	/** Publication UUID. Used with `apiKey` when `formEndpoint` is the subscriptions API. */
	publicationId?: string;
	/** Override for tests. Defaults to `setTimeout`. */
	sleep?: (ms: number) => Promise<void>;
	/** Override for tests when parsing `Retry-After` HTTP dates. */
	now?: () => number;
	/** Minimum wait between a server-side token GET and the POST. Default 2000. */
	minFormDelayMs?: number;
}

type ParsedEndpoint =
	| { kind: "form"; url: string }
	| { kind: "contacts"; url: string; publicationId?: string }
	| { kind: "subscriptions"; url: string; publicationId?: string };

function defaultFetch(): FetchLike {
	return (input, init) => fetch(input, init);
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:";
	} catch {
		return false;
	}
}

function resolveUrl(endpoint: string): string {
	if (/^https?:\/\//i.test(endpoint)) return endpoint;
	if (endpoint.startsWith("/")) return `https://gudletter.com${endpoint}`;
	return `https://gudletter.com/${endpoint}`;
}

/**
 * Public form pages live at `/f/<id>`. The JSON endpoint is `/f/<id>/json`.
 * Passing either form is accepted; `/json` is not appended twice.
 */
export function normalizeGudLetterFormJsonUrl(endpoint: string): string {
	const url = resolveUrl(endpoint.trim()).replace(/\/+$/, "");
	if (/\/json$/i.test(url)) return url;
	return `${url}/json`;
}

function parseEndpoint(
	formEndpoint: string | undefined,
	publicationId: string | undefined,
): ParsedEndpoint | null {
	if (formEndpoint) {
		const url = resolveUrl(formEndpoint.trim());
		if (!isHttpUrl(url)) return null;
		if (/\/api\/v1\/subscriptions\/?$/i.test(url)) {
			return { kind: "subscriptions", url, publicationId };
		}
		const contacts = url.match(/\/publications\/([^/]+)\/contacts\/?$/i);
		if (contacts) {
			return { kind: "contacts", url, publicationId: contacts[1] ?? publicationId };
		}
		return { kind: "form", url: normalizeGudLetterFormJsonUrl(url) };
	}
	if (publicationId) {
		return {
			kind: "subscriptions",
			url: `${GUDLETTER_API_BASE}/subscriptions`,
			publicationId,
		};
	}
	return null;
}

function firstNameFrom(name: string | undefined): string | undefined {
	if (!name) return undefined;
	const first = name.split(/\s+/)[0];
	return first || undefined;
}

function jsonBody(text: string): Record<string, unknown> {
	if (!text) return {};
	try {
		const parsed: unknown = JSON.parse(text);
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: { raw: text };
	} catch {
		return { raw: text };
	}
}

function providerError(
	error: string,
	status?: number,
	retryable = false,
	retryAfterMs?: number,
): SubscribeResult {
	return {
		ok: false,
		error,
		code: "provider_error",
		retryable,
		status,
		...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
	};
}

function mapDoubleOptIn(body: Record<string, unknown>, fallbackStatus: number): SubscribeResult {
	const statusRaw = typeof body.status === "string" ? body.status.toLowerCase() : "";
	const confirmationQueued = body.confirmationQueued === true;
	const alreadySubscribed = body.alreadySubscribed === true;
	const pendingApproval = statusRaw === "pending_approval" || fallbackStatus === 202;

	let status: SubscribeStatus = "subscribed";
	let message = "You're subscribed.";
	if (alreadySubscribed) {
		status = "already_subscribed";
		message = "You're already on the list.";
	} else if (statusRaw === "pending" || confirmationQueued) {
		status = "pending_confirmation";
		message = "Check your inbox to confirm the subscription.";
	} else if (pendingApproval) {
		status = "pending_confirmation";
		message = "Subscription received. Confirm from the email we send you.";
	}

	const id =
		(typeof body.subscriptionId === "string" && body.subscriptionId) ||
		(typeof body.id === "string" && body.id) ||
		undefined;

	return { ok: true, status, message, ...(id ? { id } : {}) };
}

function refusedMessage(body: Record<string, unknown>, fallback: string): string {
	const reason =
		(typeof body.error === "string" && body.error) ||
		(typeof body.message === "string" && body.message) ||
		(typeof body.reason === "string" && body.reason) ||
		"";
	return reason.trim() || fallback;
}

export function parseRetryAfterMs(header: string | null, now: number): number | undefined {
	if (!header) return undefined;
	const trimmed = header.trim();
	if (!trimmed) return undefined;
	const seconds = Number(trimmed);
	if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
	const date = Date.parse(trimmed);
	if (!Number.isNaN(date)) return Math.max(0, date - now);
	return undefined;
}

export function createGudLetterProvider(options: GudLetterProviderOptions): NewsletterProvider {
	const formEndpoint = options.formEndpoint?.trim() || undefined;
	const apiKey = options.apiKey?.trim() || undefined;
	const publicationId = options.publicationId?.trim() || undefined;
	const parsed = parseEndpoint(formEndpoint, publicationId);

	if (!parsed) {
		throw new GudLetterConfigError(
			"GudLetter needs GUDLETTER_FORM_ENDPOINT (https://gudletter.com/f/<id> or /api/v1/publications/<id>/contacts) or GUDLETTER_PUBLICATION_ID with GUDLETTER_API_KEY.",
		);
	}
	if (parsed.kind === "subscriptions" && !apiKey) {
		throw new GudLetterConfigError(
			"GudLetter's subscriptions API needs GUDLETTER_API_KEY (Authorization: Bearer gl_live_…).",
		);
	}
	if (parsed.kind === "subscriptions" && !parsed.publicationId) {
		throw new GudLetterConfigError("GudLetter's subscriptions API needs GUDLETTER_PUBLICATION_ID.");
	}

	const http = options.fetch ?? defaultFetch();
	const sleep = options.sleep ?? defaultSleep;
	const now = options.now ?? Date.now;
	const minFormDelayMs = options.minFormDelayMs ?? GUDLETTER_FORM_MIN_DELAY_MS;

	return {
		id: "gudletter",
		async subscribe(input: SubscribeInput): Promise<SubscribeResult> {
			const email = normalizeEmail(input.email);
			if (!email) {
				return { ok: false, error: "Enter a valid email address.", code: "invalid_email" };
			}
			const name = normalizeName(input.name);
			const source = input.source ?? "website";

			try {
				if (parsed.kind === "subscriptions") {
					return await postSubscriptions(http, parsed.url, apiKey, {
						publicationId: parsed.publicationId as string,
						email,
						name,
						source,
						metadata: input.metadata,
					});
				}
				if (parsed.kind === "contacts") {
					return await postContacts(http, parsed.url, apiKey, {
						email,
						name,
						source,
						metadata: input.metadata,
					});
				}
				return await postFormJson(http, parsed.url, {
					email,
					name,
					token: input.token?.trim() || undefined,
					sleep,
					now,
					minFormDelayMs,
				});
			} catch (err) {
				return providerError(
					err instanceof Error ? err.message : "Newsletter signup failed. Try again in a moment.",
					undefined,
					true,
				);
			}
		},
	};
}

async function postSubscriptions(
	http: FetchLike,
	url: string,
	apiKey: string | undefined,
	input: {
		publicationId: string;
		email: string;
		name?: string;
		source: string;
		metadata?: Record<string, string>;
	},
): Promise<SubscribeResult> {
	const firstName = firstNameFrom(input.name);
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		Accept: "application/json",
	};
	if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

	const res = await http(url, {
		method: "POST",
		headers,
		body: JSON.stringify({
			publicationId: input.publicationId,
			email: input.email,
			...(firstName ? { firstName } : {}),
			source: input.source === "form" ? "form" : "website",
			...(input.metadata ? { fields: input.metadata } : {}),
		}),
	});
	return readGudLetterResponse(res, Date.now());
}

async function postContacts(
	http: FetchLike,
	url: string,
	apiKey: string | undefined,
	input: {
		email: string;
		name?: string;
		source: string;
		metadata?: Record<string, string>;
	},
): Promise<SubscribeResult> {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		Accept: "application/json",
	};
	if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

	const res = await http(url, {
		method: "POST",
		headers,
		body: JSON.stringify({
			email: input.email,
			...(input.name ? { name: input.name } : {}),
			source: input.source,
			...(input.metadata ? { metadata: input.metadata } : {}),
		}),
	});
	return readGudLetterResponse(res, Date.now());
}

async function fetchFormToken(
	http: FetchLike,
	url: string,
): Promise<{ token: string; waitMs?: number } | SubscribeResult> {
	const res = await http(url, {
		method: "GET",
		headers: { Accept: "application/json" },
	});
	const body = jsonBody(await res.text());
	if (!res.ok) {
		return providerError(
			refusedMessage(body, "Could not start newsletter signup. Try again in a moment."),
			res.status,
			res.status >= 500,
		);
	}
	const token = typeof body.token === "string" ? body.token.trim() : "";
	if (!token) {
		return providerError("GudLetter form JSON endpoint did not return a token.");
	}
	const waitMs =
		typeof body.waitMs === "number" && Number.isFinite(body.waitMs) ? body.waitMs : undefined;
	return waitMs !== undefined ? { token, waitMs } : { token };
}

/**
 * Non-destructive GET against `/f/<id>/json`. Confirms the form issues a
 * token without creating a subscriber.
 */
export async function handshakeGudLetterForm(
	formEndpoint: string,
	http: FetchLike = defaultFetch(),
): Promise<{ ok: true; fields?: string[] } | { ok: false; error: string; status?: number }> {
	const trimmed = formEndpoint.trim();
	if (!trimmed) {
		return { ok: false, error: "Enter a GudLetter form URL such as https://gudletter.com/f/<id>." };
	}
	let url: string;
	try {
		url = normalizeGudLetterFormJsonUrl(trimmed);
	} catch {
		return { ok: false, error: "Enter a GudLetter form URL such as https://gudletter.com/f/<id>." };
	}
	try {
		const res = await http(url, { method: "GET", headers: { Accept: "application/json" } });
		const body = jsonBody(await res.text());
		if (!res.ok) {
			return {
				ok: false,
				error: refusedMessage(body, `GudLetter responded with HTTP ${res.status}.`),
				status: res.status,
			};
		}
		const token = typeof body.token === "string" ? body.token.trim() : "";
		if (!token) {
			return { ok: false, error: "The form endpoint responded, but it did not return a token." };
		}
		const fields = Array.isArray(body.fields)
			? body.fields.filter((item): item is string => typeof item === "string")
			: undefined;
		return fields && fields.length > 0 ? { ok: true, fields } : { ok: true };
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : "Could not reach the GudLetter form endpoint.",
		};
	}
}

function formPostInit(
	email: string,
	token: string,
	firstName: string | undefined,
	idempotencyKey: string,
): RequestInit {
	return {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json",
			"Idempotency-Key": idempotencyKey,
		},
		body: JSON.stringify({
			email,
			token,
			...(firstName ? { firstName } : {}),
		}),
	};
}

function isRetryPayload(body: Record<string, unknown>): body is {
	code: "retry";
	token: string;
	waitMs: number;
} {
	const token = typeof body.token === "string" ? body.token.trim() : "";
	const waitMs = body.waitMs;
	return (
		body.code === "retry" &&
		token.length > 0 &&
		typeof waitMs === "number" &&
		Number.isFinite(waitMs) &&
		waitMs >= 0
	);
}

async function postFormJson(
	http: FetchLike,
	url: string,
	input: {
		email: string;
		name?: string;
		token?: string;
		sleep: (ms: number) => Promise<void>;
		now: () => number;
		minFormDelayMs: number;
	},
): Promise<SubscribeResult> {
	const firstName = firstNameFrom(input.name);
	const idempotencyKey = crypto.randomUUID();
	let token = input.token;

	if (!token) {
		const issued = await fetchFormToken(http, url);
		if ("ok" in issued) return issued;
		token = issued.token;
		const delay = issued.waitMs ?? input.minFormDelayMs;
		if (delay > 0) await input.sleep(delay);
	}

	const first = await http(url, formPostInit(input.email, token, firstName, idempotencyKey));
	const firstText = await first.text();
	const firstBody = jsonBody(firstText);

	if (first.status === 400 && isRetryPayload(firstBody)) {
		if (firstBody.waitMs > 0) await input.sleep(firstBody.waitMs);
		const retry = await http(
			url,
			formPostInit(input.email, firstBody.token, firstName, idempotencyKey),
		);
		return readFormJsonResponse(retry, await retry.text(), input.now());
	}

	return readFormJsonResponse(first, firstText, input.now(), firstBody);
}

async function readFormJsonResponse(
	res: Response,
	text: string,
	now: number,
	parsed?: Record<string, unknown>,
): Promise<SubscribeResult> {
	const body = parsed ?? jsonBody(text);

	if (res.status === 200 && body.ok === true) {
		return {
			ok: true,
			status: "subscribed",
			message: "You're subscribed. If a confirmation email arrives, tap the link to finish.",
		};
	}

	if (res.ok) {
		return mapDoubleOptIn(body, res.status);
	}

	if (res.status === 422) {
		return {
			ok: false,
			error: refusedMessage(body, "This email could not be subscribed."),
			code: "rejected",
			status: 422,
		};
	}

	if (res.status === 429) {
		const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"), now);
		return providerError(
			refusedMessage(body, "Too many signup attempts. Try again in a moment."),
			429,
			true,
			retryAfterMs,
		);
	}

	return readGudLetterResponseFromBody(res, body);
}

async function readGudLetterResponse(res: Response, now: number): Promise<SubscribeResult> {
	if (res.status === 429) {
		const body = jsonBody(await res.text());
		const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"), now);
		return providerError(
			refusedMessage(body, "Too many signup attempts. Try again in a moment."),
			429,
			true,
			retryAfterMs,
		);
	}
	const body = jsonBody(await res.text());
	return readGudLetterResponseFromBody(res, body);
}

function readGudLetterResponseFromBody(
	res: Response,
	body: Record<string, unknown>,
): SubscribeResult {
	if (res.status === 202 || res.ok) {
		return mapDoubleOptIn(body, res.status);
	}

	if (res.status === 400 || res.status === 409 || res.status === 422) {
		return {
			ok: false,
			error: refusedMessage(body, "This email could not be subscribed."),
			code: "rejected",
			status: res.status,
		};
	}

	return providerError(
		refusedMessage(body, "Newsletter signup failed. Try again in a moment."),
		res.status,
		res.status >= 500,
	);
}
