/**
 * Mailer settings document stored in plugin `_plugin_storage` (collection
 * `settings`, id `default`). Secrets are AES-GCM envelopes, never plaintext.
 */

import {
	MISSING_ENCRYPTION_KEY_MESSAGE,
	decryptSecret,
	encryptSecret,
	maskSecret,
	resolveEncryptionSecret,
	shouldPreserveSecret,
} from "./crypto";
import type { MailerProviderId } from "./types";

export const SETTINGS_COLLECTION = "settings";
export const SETTINGS_DOCUMENT_ID = "default";

export const MAILER_PROVIDERS: readonly MailerProviderId[] = [
	"resend",
	"postmark",
	"ses",
	"smtp",
	"console",
];

export const SECRET_FIELDS = [
	"apiKey",
	"serverToken",
	"accessKeyId",
	"secretAccessKey",
	"smtpUrl",
	"pass",
] as const;

export type MailerSecretField = (typeof SECRET_FIELDS)[number];

const SECRET_ENC_KEY: Record<MailerSecretField, string> = {
	apiKey: "apiKeyEnc",
	serverToken: "serverTokenEnc",
	accessKeyId: "accessKeyIdEnc",
	secretAccessKey: "secretAccessKeyEnc",
	smtpUrl: "smtpUrlEnc",
	pass: "passEnc",
};

export interface StoredMailerSettings {
	provider: MailerProviderId;
	fromName: string;
	fromEmail: string;
	messageStream: string;
	region: string;
	configurationSet: string;
	host: string;
	port: number | null;
	user: string;
	secure: boolean;
	apiKeyEnc?: string;
	serverTokenEnc?: string;
	accessKeyIdEnc?: string;
	secretAccessKeyEnc?: string;
	smtpUrlEnc?: string;
	passEnc?: string;
	updatedAt: string;
}

export interface SecretPreview {
	hasSecret: boolean;
	preview: string | null;
}

export interface PublicMailerSettings {
	provider: MailerProviderId;
	fromName: string;
	fromEmail: string;
	messageStream: string;
	region: string;
	configurationSet: string;
	host: string;
	port: number | null;
	user: string;
	secure: boolean;
	secrets: Record<MailerSecretField, SecretPreview>;
	updatedAt: string | null;
}

export interface DecryptedMailerSecrets {
	apiKey?: string;
	serverToken?: string;
	accessKeyId?: string;
	secretAccessKey?: string;
	smtpUrl?: string;
	pass?: string;
}

export interface MailerSettingsPatch {
	provider?: unknown;
	fromName?: unknown;
	fromEmail?: unknown;
	messageStream?: unknown;
	region?: unknown;
	configurationSet?: unknown;
	host?: unknown;
	port?: unknown;
	user?: unknown;
	secure?: unknown;
	apiKey?: unknown;
	serverToken?: unknown;
	accessKeyId?: unknown;
	secretAccessKey?: unknown;
	smtpUrl?: unknown;
	pass?: unknown;
}

export type SettingsStore = {
	get(id: string): Promise<unknown>;
	put?(id: string, data: Record<string, unknown>): Promise<void>;
};

export type MailerStorage =
	| SettingsStore
	| { settings?: SettingsStore }
	| { [SETTINGS_COLLECTION]?: SettingsStore };

export function isMailerProvider(value: unknown): value is MailerProviderId {
	return typeof value === "string" && (MAILER_PROVIDERS as readonly string[]).includes(value);
}

export function formatFromAddress(fromName: string, fromEmail: string): string | undefined {
	const email = fromEmail.trim();
	if (!email) return undefined;
	const name = fromName.trim();
	return name ? `${name} <${email}>` : email;
}

export function parseFromAddress(from: string | undefined): {
	fromName: string;
	fromEmail: string;
} {
	if (!from) return { fromName: "", fromEmail: "" };
	const trimmed = from.trim();
	const match = trimmed.match(/^(.*?)\s*<([^>]+)>$/);
	if (match) {
		return {
			fromName: (match[1] ?? "").trim().replace(/^"|"$/g, ""),
			fromEmail: (match[2] ?? "").trim(),
		};
	}
	return { fromName: "", fromEmail: trimmed };
}

function asStore(storage: MailerStorage | null | undefined): SettingsStore | null {
	if (!storage) return null;
	if (typeof (storage as SettingsStore).get === "function") return storage as SettingsStore;
	const boxed = storage as { settings?: SettingsStore };
	if (boxed.settings && typeof boxed.settings.get === "function") return boxed.settings;
	return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function emptyStored(provider: MailerProviderId = "console"): StoredMailerSettings {
	return {
		provider,
		fromName: "",
		fromEmail: "",
		messageStream: "",
		region: "",
		configurationSet: "",
		host: "",
		port: null,
		user: "",
		secure: false,
		updatedAt: "",
	};
}

export function parseStoredSettings(raw: unknown): StoredMailerSettings | null {
	if (!isRecord(raw)) return null;
	if (!isMailerProvider(raw.provider)) return null;
	const portRaw = raw.port;
	let port: number | null = null;
	if (typeof portRaw === "number" && Number.isFinite(portRaw)) port = portRaw;
	else if (typeof portRaw === "string" && portRaw.trim()) {
		const n = Number(portRaw);
		if (Number.isFinite(n)) port = n;
	}
	return {
		provider: raw.provider,
		fromName: asString(raw.fromName),
		fromEmail: asString(raw.fromEmail),
		messageStream: asString(raw.messageStream),
		region: asString(raw.region),
		configurationSet: asString(raw.configurationSet),
		host: asString(raw.host),
		port,
		user: asString(raw.user),
		secure: raw.secure === true,
		apiKeyEnc: asString(raw.apiKeyEnc) || undefined,
		serverTokenEnc: asString(raw.serverTokenEnc) || undefined,
		accessKeyIdEnc: asString(raw.accessKeyIdEnc) || undefined,
		secretAccessKeyEnc: asString(raw.secretAccessKeyEnc) || undefined,
		smtpUrlEnc: asString(raw.smtpUrlEnc) || undefined,
		passEnc: asString(raw.passEnc) || undefined,
		updatedAt: asString(raw.updatedAt),
	};
}

export async function loadStoredSettings(
	storage: MailerStorage | null | undefined,
): Promise<StoredMailerSettings | null> {
	const store = asStore(storage);
	if (!store) return null;
	try {
		return parseStoredSettings(await store.get(SETTINGS_DOCUMENT_ID));
	} catch {
		return null;
	}
}

async function decryptField(
	envelope: string | undefined,
	secretKey: string | null,
): Promise<string | undefined> {
	if (!envelope) return undefined;
	if (!secretKey) return undefined;
	return decryptSecret(envelope, secretKey);
}

export async function decryptStoredSecrets(
	stored: StoredMailerSettings,
	secretKey: string | null,
): Promise<DecryptedMailerSecrets> {
	if (!secretKey) return {};
	const out: DecryptedMailerSecrets = {};
	out.apiKey = await decryptField(stored.apiKeyEnc, secretKey);
	out.serverToken = await decryptField(stored.serverTokenEnc, secretKey);
	out.accessKeyId = await decryptField(stored.accessKeyIdEnc, secretKey);
	out.secretAccessKey = await decryptField(stored.secretAccessKeyEnc, secretKey);
	out.smtpUrl = await decryptField(stored.smtpUrlEnc, secretKey);
	out.pass = await decryptField(stored.passEnc, secretKey);
	return out;
}

function previewFor(envelope: string | undefined, plaintext: string | undefined): SecretPreview {
	if (plaintext) {
		return { hasSecret: true, preview: maskSecret(plaintext) };
	}
	if (envelope) {
		return { hasSecret: true, preview: "••••" };
	}
	return { hasSecret: false, preview: null };
}

export async function toPublicSettings(
	stored: StoredMailerSettings | null,
	secretKey: string | null,
): Promise<PublicMailerSettings | null> {
	if (!stored) return null;
	let secrets: DecryptedMailerSecrets = {};
	try {
		secrets = await decryptStoredSecrets(stored, secretKey);
	} catch {
		secrets = {};
	}
	return {
		provider: stored.provider,
		fromName: stored.fromName,
		fromEmail: stored.fromEmail,
		messageStream: stored.messageStream,
		region: stored.region,
		configurationSet: stored.configurationSet,
		host: stored.host,
		port: stored.port,
		user: stored.user,
		secure: stored.secure,
		secrets: {
			apiKey: previewFor(stored.apiKeyEnc, secrets.apiKey),
			serverToken: previewFor(stored.serverTokenEnc, secrets.serverToken),
			accessKeyId: previewFor(stored.accessKeyIdEnc, secrets.accessKeyId),
			secretAccessKey: previewFor(stored.secretAccessKeyEnc, secrets.secretAccessKey),
			smtpUrl: previewFor(stored.smtpUrlEnc, secrets.smtpUrl),
			pass: previewFor(stored.passEnc, secrets.pass),
		},
		updatedAt: stored.updatedAt || null,
	};
}

function asOptionalString(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function parsePort(
	value: unknown,
): { ok: true; value: number | null } | { ok: false; error: string } {
	if (value === undefined || value === null || value === "") return { ok: true, value: null };
	const n = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 65535) {
		return { ok: false, error: "SMTP port must be an integer between 1 and 65535." };
	}
	return { ok: true, value: n };
}

const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateSettingsPatch(
	patch: MailerSettingsPatch,
): { ok: true } | { ok: false; errors: Record<string, string> } {
	const errors: Record<string, string> = {};
	if (patch.provider !== undefined && !isMailerProvider(patch.provider)) {
		errors.provider = "Choose resend, postmark, ses, smtp, or console.";
	}
	if (
		patch.fromEmail !== undefined &&
		typeof patch.fromEmail === "string" &&
		patch.fromEmail.trim()
	) {
		const email = patch.fromEmail.trim();
		const extracted = parseFromAddress(email).fromEmail || email;
		if (!EMAIL_LIKE.test(extracted)) {
			errors.fromEmail = "Enter a from address such as noreply@example.com.";
		}
	}
	if (patch.port !== undefined) {
		const port = parsePort(patch.port);
		if (!port.ok) errors.port = port.error;
	}
	if (Object.keys(errors).length > 0) return { ok: false, errors };
	return { ok: true };
}

export async function applySettingsPatch(
	current: StoredMailerSettings | null,
	patch: MailerSettingsPatch,
	env: Record<string, string | undefined>,
): Promise<
	| { ok: true; stored: StoredMailerSettings }
	| { ok: false; error: string; errors?: Record<string, string> }
> {
	const valid = validateSettingsPatch(patch);
	if (!valid.ok) return { ok: false, error: "invalid_settings", errors: valid.errors };

	const next = current ? { ...current } : emptyStored();
	if (isMailerProvider(patch.provider)) next.provider = patch.provider;
	if (patch.fromName !== undefined) next.fromName = asOptionalString(patch.fromName);
	if (patch.fromEmail !== undefined) {
		const raw = asOptionalString(patch.fromEmail);
		const parsed = parseFromAddress(raw);
		next.fromEmail = parsed.fromEmail || raw;
		if (!next.fromName && parsed.fromName) next.fromName = parsed.fromName;
	}
	if (patch.messageStream !== undefined) next.messageStream = asOptionalString(patch.messageStream);
	if (patch.region !== undefined) next.region = asOptionalString(patch.region);
	if (patch.configurationSet !== undefined) {
		next.configurationSet = asOptionalString(patch.configurationSet);
	}
	if (patch.host !== undefined) next.host = asOptionalString(patch.host);
	if (patch.port !== undefined) {
		const port = parsePort(patch.port);
		if (port.ok) next.port = port.value;
	}
	if (patch.user !== undefined) next.user = asOptionalString(patch.user);
	if (patch.secure !== undefined) next.secure = patch.secure === true || patch.secure === "true";

	const incomingSecrets = SECRET_FIELDS.filter((field) => !shouldPreserveSecret(patch[field]));
	const encryption = resolveEncryptionSecret(env);
	if (incomingSecrets.length > 0 && !encryption) {
		return { ok: false, error: MISSING_ENCRYPTION_KEY_MESSAGE };
	}

	if (incomingSecrets.length > 0 && encryption) {
		for (const field of incomingSecrets) {
			const value = asOptionalString(patch[field]);
			const encKey = SECRET_ENC_KEY[field] as keyof StoredMailerSettings;
			if (!value) {
				delete next[encKey];
				continue;
			}
			(next as unknown as Record<string, unknown>)[encKey] = await encryptSecret(
				value,
				encryption.secret,
			);
		}
	}

	next.updatedAt = new Date().toISOString();
	return { ok: true, stored: next };
}

export async function saveStoredSettings(
	storage: MailerStorage,
	stored: StoredMailerSettings,
): Promise<void> {
	const store = asStore(storage);
	if (!store?.put) {
		throw new Error("Plugin storage is not writable.");
	}
	await store.put(SETTINGS_DOCUMENT_ID, stored as unknown as Record<string, unknown>);
}
