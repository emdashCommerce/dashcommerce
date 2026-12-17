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

/** The error to throw for a failed admin request, carrying the JSON body for per-field errors. */
export async function responseError(
	res: Response,
	fallback: string,
): Promise<Error & { body?: unknown }> {
	const body: unknown = await res
		.clone()
		.json()
		.catch(() => undefined);
	return Object.assign(new Error(await responseErrorMessage(res, fallback)), { body });
}
