/**
 * Merge process.env with a plugin/runtime env bag. Workers often have
 * bindings on `ctx.env` while Node uses `process.env`.
 */

export function processEnv(): Record<string, string | undefined> {
	try {
		if (typeof process !== "undefined" && process.env) {
			return process.env as Record<string, string | undefined>;
		}
	} catch {
		/* sandbox without process */
	}
	return {};
}

function asEnvRecord(value: unknown): Record<string, string | undefined> {
	if (!value || typeof value !== "object") return {};
	const out: Record<string, string | undefined> = {};
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		if (typeof entry === "string") out[key] = entry;
	}
	return out;
}

export function collectEnv(source?: unknown): Record<string, string | undefined> {
	const out: Record<string, string | undefined> = { ...processEnv() };
	if (!source || typeof source !== "object") return out;
	const rec = source as Record<string, unknown>;
	Object.assign(out, asEnvRecord(rec));
	if (rec.env && typeof rec.env === "object") Object.assign(out, asEnvRecord(rec.env));
	const runtime = rec.runtime;
	if (runtime && typeof runtime === "object") {
		const rt = runtime as Record<string, unknown>;
		if (rt.env && typeof rt.env === "object") Object.assign(out, asEnvRecord(rt.env));
	}
	return out;
}
