/**
 * The message to show for a failed admin request. DashCommerce routes answer
 * `{ "error": "…" }`; EmDash's own routes answer `{ "error": { "message": "…" } }`.
 * Either way the merchant sees the server's reason (for example why a provider
 * refused a refund) rather than "Request failed with 409".
 */
export async function responseErrorMessage(res: Response, fallback: string): Promise<string> {
	let body: unknown;
	try {
		body = await res.clone().json();
	} catch {
		return fallback;
	}
	if (!body || typeof body !== "object") return fallback;
	const error = (body as { error?: unknown; message?: unknown }).error;
	if (typeof error === "string" && error.trim()) return error.trim();
	if (error && typeof error === "object") {
		const message = (error as { message?: unknown }).message;
		if (typeof message === "string" && message.trim()) return message.trim();
	}
	const message = (body as { message?: unknown }).message;
	if (typeof message === "string" && message.trim()) return message.trim();
	return fallback;
}

/**
 * A failed admin request. Keeps the HTTP status, the JSON body (for per-field
 * errors) and, for structured errors
 * (`{ "error": { "code": "…", "message": "…", … } }`), the code and the other
 * fields, so a page can act on them: the Counter sale page tells "counter
 * sales are off" (404) from a sale it can't start (409), and the refund card
 * unlocks after `REFUND_REFUSED` and stays locked to the refund after
 * `REFUND_UNCONFIRMED`.
 */
export class AdminApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code?: string,
		readonly details: Record<string, unknown> = {},
		readonly body?: unknown,
	) {
		super(message);
		this.name = "AdminApiError";
	}
}

/** The {@link AdminApiError} to throw for a failed admin request, with its message as {@link responseErrorMessage} reads it. */
export async function responseError(res: Response, fallback: string): Promise<AdminApiError> {
	const message = await responseErrorMessage(res, fallback);
	const body: unknown = await res
		.clone()
		.json()
		.catch(() => undefined);
	const error = (body as { error?: unknown } | null | undefined)?.error;
	if (!error || typeof error !== "object") {
		return new AdminApiError(message, res.status, undefined, {}, body);
	}
	const { code, message: _message, ...details } = error as Record<string, unknown>;
	return new AdminApiError(
		message,
		res.status,
		typeof code === "string" ? code : undefined,
		details,
		body,
	);
}
