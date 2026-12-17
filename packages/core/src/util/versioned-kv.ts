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
