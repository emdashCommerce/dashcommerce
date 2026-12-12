import type { NewsletterProvider, SubscribeInput, SubscribeResult } from "./types";
import { isHoneypotFilled, normalizeEmail, normalizeName, normalizeSource } from "./validate";

const NOT_CONFIGURED_MESSAGE =
	"Newsletter signup is not configured. Set GUDLETTER_FORM_ENDPOINT or NEWSLETTER_WEBHOOK_URL.";

export interface NewsletterHandlerOptions {
	/** `null` when no provider is configured: the handler answers 503, never 500. */
	provider: NewsletterProvider | null;
	source?: string;
	notConfiguredMessage?: string;
	/** Redirect classic form posts back to the referrer with `?newsletter=`. Default true. */
	redirectOnFormPost?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function wantsJson(request: Request, isFormPost: boolean): boolean {
	if (!isFormPost) return true;
	const accept = request.headers.get("accept") ?? "";
	return accept.includes("application/json");
}

function isFormContentType(contentType: string): boolean {
	return (
		contentType.includes("application/x-www-form-urlencoded") ||
		contentType.includes("multipart/form-data")
	);
}

async function readFields(request: Request): Promise<{
	fields: Record<string, unknown>;
	isFormPost: boolean;
}> {
	const contentType = request.headers.get("content-type") ?? "";
	if (isFormContentType(contentType)) {
		const form = await request.formData();
		const fields: Record<string, unknown> = {};
		for (const [key, value] of form.entries()) {
			if (typeof value === "string") fields[key] = value;
		}
		return { fields, isFormPost: true };
	}

	const text = await request.text();
	if (!text.trim()) return { fields: {}, isFormPost: false };
	try {
		const parsed: unknown = JSON.parse(text);
		return { fields: isRecord(parsed) ? parsed : {}, isFormPost: false };
	} catch {
		throw new SyntaxError("Body must be JSON or a form post.");
	}
}

function metadataFrom(fields: Record<string, unknown>): Record<string, string> | undefined {
	const raw = fields.metadata;
	if (!isRecord(raw)) return undefined;
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "string" && value.trim()) out[key] = value.trim();
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function jsonResponse(body: unknown, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8" },
	});
}

function redirectFor(result: SubscribeResult, request: Request): Response {
	const referer = request.headers.get("referer") || "/";
	let url: URL;
	try {
		url = new URL(referer);
	} catch {
		url = new URL("/", request.url);
	}
	if (result.ok) {
		url.searchParams.set(
			"newsletter",
			result.status === "pending_confirmation"
				? "pending"
				: result.status === "already_subscribed"
					? "already"
					: "subscribed",
		);
	} else {
		url.searchParams.set("newsletter", "error");
	}
	return Response.redirect(url.toString(), 303);
}

function httpStatusFor(result: SubscribeResult): number {
	if (result.ok) return 200;
	if (result.code === "invalid_email" || result.code === "spam") return 400;
	if (result.code === "not_configured") return 503;
	if (result.code === "rejected") return result.status && result.status < 500 ? result.status : 400;
	return result.status && result.status >= 400 ? result.status : 502;
}

function publicBody(result: SubscribeResult): Record<string, unknown> {
	if (result.ok) {
		return {
			ok: true,
			status: result.status,
			message: result.message,
		};
	}
	return {
		ok: false,
		error: result.error,
		code: result.code,
	};
}

/**
 * Astro / Web `Request` → `Response` helper. Validates the email, drops
 * honeypot spam as a fake success, and never throws a 500 on a missing
 * provider.
 */
export function createNewsletterHandler(
	options: NewsletterHandlerOptions,
): (request: Request) => Promise<Response> {
	const sourceDefault = options.source ?? "website";
	const notConfigured = options.notConfiguredMessage ?? NOT_CONFIGURED_MESSAGE;
	const redirectOnFormPost = options.redirectOnFormPost !== false;

	return async (request: Request): Promise<Response> => {
		if (request.method !== "POST") {
			return jsonResponse({ ok: false, error: "Use POST to subscribe.", code: "rejected" }, 405);
		}

		let fields: Record<string, unknown>;
		let isFormPost: boolean;
		try {
			({ fields, isFormPost } = await readFields(request));
		} catch {
			return jsonResponse(
				{
					ok: false,
					error: "Send JSON or a form post with an email field.",
					code: "invalid_email",
				},
				400,
			);
		}

		const respond = (result: SubscribeResult): Response => {
			if (redirectOnFormPost && isFormPost && !wantsJson(request, isFormPost)) {
				return redirectFor(result, request);
			}
			return jsonResponse(publicBody(result), httpStatusFor(result));
		};

		if (isHoneypotFilled(fields)) {
			return respond({
				ok: true,
				status: "subscribed",
				message: "You're subscribed.",
			});
		}

		if (!options.provider) {
			return respond({
				ok: false,
				error: notConfigured,
				code: "not_configured",
			});
		}

		const email = normalizeEmail(fields.email);
		if (!email) {
			return respond({
				ok: false,
				error: "Enter a valid email address.",
				code: "invalid_email",
			});
		}

		const input: SubscribeInput = {
			email,
			source: normalizeSource(fields.source) ?? sourceDefault,
		};
		const name = normalizeName(fields.name) ?? normalizeName(fields.firstName);
		if (name) input.name = name;
		const metadata = metadataFrom(fields);
		if (metadata) input.metadata = metadata;
		const token = typeof fields.token === "string" ? fields.token.trim() : "";
		if (token) input.token = token;

		try {
			const result = await options.provider.subscribe(input);
			return respond(result);
		} catch (err) {
			return respond({
				ok: false,
				error:
					err instanceof Error ? err.message : "Newsletter signup failed. Try again in a moment.",
				code: "provider_error",
				retryable: true,
			});
		}
	};
}

export { NOT_CONFIGURED_MESSAGE };
