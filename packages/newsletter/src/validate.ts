const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL = 254;
const MAX_NAME = 200;
const MAX_SOURCE = 120;

const HONEYPOT_FIELDS = ["website", "company", "fax", "_gotcha", "hp", "bot-field"] as const;

export function normalizeEmail(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const email = value.trim().toLowerCase();
	if (!email || email.length > MAX_EMAIL) return undefined;
	if (!EMAIL_RE.test(email)) return undefined;
	if (email.includes("..")) return undefined;
	return email;
}

export function normalizeName(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const name = value.trim();
	if (!name || name.length > MAX_NAME) return undefined;
	return name;
}

export function normalizeSource(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const source = value.trim();
	if (!source || source.length > MAX_SOURCE) return undefined;
	return source;
}

export function isHoneypotFilled(fields: Record<string, unknown>): boolean {
	for (const key of HONEYPOT_FIELDS) {
		const value = fields[key];
		if (typeof value === "string" && value.trim().length > 0) return true;
	}
	return false;
}

export { HONEYPOT_FIELDS };
