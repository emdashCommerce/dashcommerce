/**
 * AES-GCM helpers for plugin settings at rest.
 *
 * Web Crypto only (`crypto.subtle`) so the same code runs on Cloudflare
 * Workers and Node 20+. No Node `crypto` / `Buffer`.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const VERSION = "dc1";
const IV_BYTES = 12;

export const ENCRYPTION_ENV_VARS = [
	"DASHCOMMERCE_SECRET_KEY",
	"EMDASH_AUTH_SECRET",
	"AUTH_SECRET",
	"EMDASH_SECRET",
] as const;

export const MISSING_ENCRYPTION_KEY_MESSAGE =
	"Set DASHCOMMERCE_SECRET_KEY (or EMDASH_AUTH_SECRET) on the server to save credentials. Environment-variable configuration still works without it.";

export class SecretCryptoError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SecretCryptoError";
	}
}

export function resolveEncryptionSecret(
	env: Record<string, string | undefined> = {},
): { secret: string; envVar: (typeof ENCRYPTION_ENV_VARS)[number] } | null {
	for (const envVar of ENCRYPTION_ENV_VARS) {
		const secret = env[envVar]?.trim();
		if (secret) return { secret, envVar };
	}
	return null;
}

function bytesToB64Url(bytes: Uint8Array): string {
	let bin = "";
	for (const byte of bytes) bin += String.fromCharCode(byte);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64UrlToBytes(value: string): Uint8Array {
	const padded = value.replace(/-/g, "+").replace(/_/g, "/");
	const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
	const bin = atob(padded + pad);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function asBufferSource(bytes: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

async function importAesKey(secret: string): Promise<CryptoKey> {
	const hash = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
	return crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Envelope: `dc1.<iv>.<ciphertext>` (base64url). */
export async function encryptSecret(plaintext: string, secretKey: string): Promise<string> {
	if (!secretKey.trim()) {
		throw new SecretCryptoError(MISSING_ENCRYPTION_KEY_MESSAGE);
	}
	const key = await importAesKey(secretKey);
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const cipher = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		key,
		encoder.encode(plaintext),
	);
	return `${VERSION}.${bytesToB64Url(iv)}.${bytesToB64Url(new Uint8Array(cipher))}`;
}

export async function decryptSecret(envelope: string, secretKey: string): Promise<string> {
	if (!secretKey.trim()) {
		throw new SecretCryptoError(MISSING_ENCRYPTION_KEY_MESSAGE);
	}
	const parts = envelope.split(".");
	if (parts.length !== 3 || parts[0] !== VERSION || !parts[1] || !parts[2]) {
		throw new SecretCryptoError("Saved credential is not a valid encrypted value.");
	}
	const iv = b64UrlToBytes(parts[1]);
	if (iv.byteLength !== IV_BYTES) {
		throw new SecretCryptoError("Saved credential is not a valid encrypted value.");
	}
	const data = b64UrlToBytes(parts[2]);
	try {
		const key = await importAesKey(secretKey);
		const plain = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: asBufferSource(iv) },
			key,
			asBufferSource(data),
		);
		return decoder.decode(plain);
	} catch {
		throw new SecretCryptoError(
			"Could not decrypt a saved credential. The encryption key may have changed.",
		);
	}
}

/** First few characters + bullets + last four, e.g. `re_••••4x9k`. */
export function maskSecret(value: string): string {
	if (!value) return "••••";
	if (value.length <= 4) return "••••";
	const keepStart = Math.min(3, value.length - 4);
	return `${value.slice(0, keepStart)}••••${value.slice(-4)}`;
}

export const MASKED_SECRET_MARKER = "••••";

/** True when the admin left the field blank or sent the masked preview back. */
export function shouldPreserveSecret(input: unknown): boolean {
	if (input === undefined || input === null) return true;
	if (typeof input !== "string") return true;
	const trimmed = input.trim();
	if (trimmed === "") return true;
	return trimmed.includes(MASKED_SECRET_MARKER);
}
