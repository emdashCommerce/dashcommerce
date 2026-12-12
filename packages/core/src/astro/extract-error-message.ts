/**
 * Turn an API error (or a thrown value) into a string safe to render in
 * React. EmDash answers `{ error: { code, message } }`; DashCommerce
 * routes usually answer `{ error: "…" }`. Passing the object itself as a
 * React child is minified error #31 and silently unmounts the island.
 */

const MAX_DEPTH = 4;

function fromUnknown(value: unknown, depth: number): string | undefined {
	if (depth > MAX_DEPTH) return undefined;
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed || undefined;
	}
	if (value instanceof Error) {
		const trimmed = value.message.trim();
		return trimmed || undefined;
	}
	if (!value || typeof value !== "object") return undefined;

	const obj = value as { error?: unknown; message?: unknown };
	const nestedError = fromUnknown(obj.error, depth + 1);
	if (nestedError) return nestedError;
	const nestedMessage = fromUnknown(obj.message, depth + 1);
	if (nestedMessage) return nestedMessage;
	return undefined;
}

/**
 * Readable message from `err`, or `fallback` when nothing usable is found.
 *
 * Accepts a string, an `Error`, `{ message }`, `{ error }` (string or
 * `{ message }`), or a full response body wrapping any of those.
 */
export function extractErrorMessage(err: unknown, fallback: string): string {
	return fromUnknown(err, 0) ?? fallback;
}
