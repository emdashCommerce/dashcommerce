import type { PluginContext } from "emdash";

/**
 * EmDash 1.x KV calls that carry a revision. EmDash 0.37 (still supported)
 * has none of them, so each is optional and callers check before using it.
 */
export interface VersionedKV {
	getVersioned?<T = unknown>(name: string): Promise<{ value: T; revision: string } | null>;
	compareAndSet?(
		name: string,
		expectedRevision: string | null,
		value: unknown,
	): Promise<{ applied: boolean }>;
	compareAndDelete?(name: string, expectedRevision: string): Promise<{ applied: boolean }>;
}

export function versionedKv(kv: PluginContext["kv"]): VersionedKV {
	return kv as unknown as VersionedKV;
}

/**
 * Change one KV value with compare-and-set, so requests arriving together
 * cannot both read the old value. `next` returns null to refuse. False when
 * refused, or when the key stays too busy to win (counted as a refusal).
 */
export async function updateKv<T>(
	ctx: PluginContext,
	key: string,
	next: (current: T | null) => T | null,
	attempts = 20,
): Promise<boolean> {
	const kv = versionedKv(ctx.kv);
	if (typeof kv.getVersioned !== "function" || typeof kv.compareAndSet !== "function") {
		// shortcut: EmDash 0.37 has no conditional writes, so read then write; a burst can overshoot a limit.
		const value = next(await ctx.kv.get<T>(key));
		if (value === null) return false;
		await ctx.kv.set(key, value);
		return true;
	}
	for (let attempt = 0; attempt < attempts; attempt++) {
		const current = await kv.getVersioned<T>(key);
		const value = next(current?.value ?? null);
		if (value === null) return false;
		if ((await kv.compareAndSet(key, current?.revision ?? null, value)).applied) return true;
	}
	return false;
}
