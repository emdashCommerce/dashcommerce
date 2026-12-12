import {
	MISSING_ENCRYPTION_KEY_MESSAGE,
	decryptSecret,
	encryptSecret,
	maskSecret,
	resolveEncryptionSecret,
	shouldPreserveSecret,
} from "./crypto";

export const SETTINGS_COLLECTION = "settings";
export const SETTINGS_DOCUMENT_ID = "default";

export const NEWSLETTER_PROVIDERS = ["gudletter", "webhook"] as const;
export type NewsletterProviderId = (typeof NEWSLETTER_PROVIDERS)[number];

export const SECRET_FIELDS = ["authHeader", "signingSecret"] as const;
export type NewsletterSecretField = (typeof SECRET_FIELDS)[number];

export interface StoredNewsletterSettings {
	enabled: boolean;
	provider: NewsletterProviderId;
	formEndpoint: string;
	webhookUrl: string;
	tags: string[];
	authHeaderEnc?: string;
	signingSecretEnc?: string;
	updatedAt: string;
}

export interface SecretPreview {
	hasSecret: boolean;
	preview: string | null;
}

export interface PublicNewsletterSettings {
	enabled: boolean;
	provider: NewsletterProviderId;
	formEndpoint: string;
	webhookUrl: string;
	tags: string[];
	secrets: Record<NewsletterSecretField, SecretPreview>;
	updatedAt: string | null;
}

export interface DecryptedNewsletterSecrets {
	authHeader?: string;
	signingSecret?: string;
}

export interface NewsletterSettingsPatch {
	enabled?: unknown;
	provider?: unknown;
	formEndpoint?: unknown;
	webhookUrl?: unknown;
	tags?: unknown;
	authHeader?: unknown;
	signingSecret?: unknown;
}

export type SettingsStore = {
	get(id: string): Promise<unknown>;
	put?(id: string, data: Record<string, unknown>): Promise<void>;
};

export type NewsletterStorage = SettingsStore | { settings?: SettingsStore };

export function isNewsletterProvider(value: unknown): value is NewsletterProviderId {
	return typeof value === "string" && (NEWSLETTER_PROVIDERS as readonly string[]).includes(value);
}

function asStore(storage: NewsletterStorage | null | undefined): SettingsStore | null {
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

function parseTags(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value
			.filter((item): item is string => typeof item === "string")
			.map((item) => item.trim())
			.filter(Boolean);
	}
	if (typeof value === "string") {
		return value
			.split(",")
			.map((item) => item.trim())
			.filter(Boolean);
	}
	return [];
}

function emptyStored(): StoredNewsletterSettings {
	return {
		enabled: true,
		provider: "gudletter",
		formEndpoint: "",
		webhookUrl: "",
		tags: [],
		updatedAt: "",
	};
}

export function parseStoredSettings(raw: unknown): StoredNewsletterSettings | null {
	if (!isRecord(raw)) return null;
	if (!isNewsletterProvider(raw.provider)) return null;
	return {
		enabled: raw.enabled !== false,
		provider: raw.provider,
		formEndpoint: asString(raw.formEndpoint),
		webhookUrl: asString(raw.webhookUrl),
		tags: parseTags(raw.tags),
		authHeaderEnc: asString(raw.authHeaderEnc) || undefined,
		signingSecretEnc: asString(raw.signingSecretEnc) || undefined,
		updatedAt: asString(raw.updatedAt),
	};
}

export async function loadStoredSettings(
	storage: NewsletterStorage | null | undefined,
): Promise<StoredNewsletterSettings | null> {
	const store = asStore(storage);
	if (!store) return null;
	try {
		return parseStoredSettings(await store.get(SETTINGS_DOCUMENT_ID));
	} catch {
		return null;
	}
}

export async function decryptStoredSecrets(
	stored: StoredNewsletterSettings,
	secretKey: string | null,
): Promise<DecryptedNewsletterSecrets> {
	if (!secretKey) return {};
	const out: DecryptedNewsletterSecrets = {};
	if (stored.authHeaderEnc) out.authHeader = await decryptSecret(stored.authHeaderEnc, secretKey);
	if (stored.signingSecretEnc) {
		out.signingSecret = await decryptSecret(stored.signingSecretEnc, secretKey);
	}
	return out;
}

function previewFor(envelope: string | undefined, plaintext: string | undefined): SecretPreview {
	if (plaintext) return { hasSecret: true, preview: maskSecret(plaintext) };
	if (envelope) return { hasSecret: true, preview: "••••" };
	return { hasSecret: false, preview: null };
}

export async function toPublicSettings(
	stored: StoredNewsletterSettings | null,
	secretKey: string | null,
): Promise<PublicNewsletterSettings | null> {
	if (!stored) return null;
	let secrets: DecryptedNewsletterSecrets = {};
	try {
		secrets = await decryptStoredSecrets(stored, secretKey);
	} catch {
		secrets = {};
	}
	return {
		enabled: stored.enabled,
		provider: stored.provider,
		formEndpoint: stored.formEndpoint,
		webhookUrl: stored.webhookUrl,
		tags: stored.tags,
		secrets: {
			authHeader: previewFor(stored.authHeaderEnc, secrets.authHeader),
			signingSecret: previewFor(stored.signingSecretEnc, secrets.signingSecret),
		},
		updatedAt: stored.updatedAt || null,
	};
}

export function validateSettingsPatch(
	patch: NewsletterSettingsPatch,
): { ok: true } | { ok: false; errors: Record<string, string> } {
	const errors: Record<string, string> = {};
	if (patch.provider !== undefined && !isNewsletterProvider(patch.provider)) {
		errors.provider = "Choose gudletter or webhook.";
	}
	if (
		patch.enabled !== undefined &&
		typeof patch.enabled !== "boolean" &&
		patch.enabled !== "true" &&
		patch.enabled !== "false"
	) {
		errors.enabled = "enabled must be a boolean.";
	}
	if (Object.keys(errors).length > 0) return { ok: false, errors };
	return { ok: true };
}

export async function applySettingsPatch(
	current: StoredNewsletterSettings | null,
	patch: NewsletterSettingsPatch,
	env: Record<string, string | undefined>,
): Promise<
	| { ok: true; stored: StoredNewsletterSettings }
	| { ok: false; error: string; errors?: Record<string, string> }
> {
	const valid = validateSettingsPatch(patch);
	if (!valid.ok) return { ok: false, error: "invalid_settings", errors: valid.errors };

	const next = current ? { ...current } : emptyStored();
	if (patch.enabled !== undefined) {
		next.enabled = patch.enabled === true || patch.enabled === "true";
	}
	if (isNewsletterProvider(patch.provider)) next.provider = patch.provider;
	if (patch.formEndpoint !== undefined) next.formEndpoint = asString(patch.formEndpoint).trim();
	if (patch.webhookUrl !== undefined) next.webhookUrl = asString(patch.webhookUrl).trim();
	if (patch.tags !== undefined) next.tags = parseTags(patch.tags);

	const incoming = SECRET_FIELDS.filter((field) => !shouldPreserveSecret(patch[field]));
	const encryption = resolveEncryptionSecret(env);
	if (incoming.length > 0 && !encryption) {
		return { ok: false, error: MISSING_ENCRYPTION_KEY_MESSAGE };
	}
	if (incoming.length > 0 && encryption) {
		for (const field of incoming) {
			const value = asString(patch[field]).trim();
			const encKey = field === "authHeader" ? "authHeaderEnc" : "signingSecretEnc";
			if (!value) {
				delete next[encKey];
				continue;
			}
			next[encKey] = await encryptSecret(value, encryption.secret);
		}
	}

	next.updatedAt = new Date().toISOString();
	return { ok: true, stored: next };
}

export async function saveStoredSettings(
	storage: NewsletterStorage,
	stored: StoredNewsletterSettings,
): Promise<void> {
	const store = asStore(storage);
	if (!store?.put) throw new Error("Plugin storage is not writable.");
	await store.put(SETTINGS_DOCUMENT_ID, stored as unknown as Record<string, unknown>);
}
