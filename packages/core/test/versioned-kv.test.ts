/**
 * updateKv: compare-and-set on EmDash 1.x, read-then-write on 0.37.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import { updateKv } from "../src/util/versioned-kv";

function versionedCtx(opts?: { failFirst?: number }) {
	const data = new Map<string, unknown>();
	const revisions = new Map<string, string>();
	let n = 0;
	let remainingFails = opts?.failFirst ?? 0;
	const kv = {
		get: async <T>(key: string): Promise<T | null> => (data.has(key) ? (data.get(key) as T) : null),
		set: async (key: string, value: unknown) => {
			data.set(key, value);
			revisions.set(key, String(++n));
		},
		getVersioned: async <T>(key: string) => {
			if (!data.has(key)) return null;
			return { value: data.get(key) as T, revision: revisions.get(key) ?? "0" };
		},
		compareAndSet: async (key: string, expected: string | null, value: unknown) => {
			if (remainingFails > 0) {
				remainingFails -= 1;
				return { applied: false };
			}
			const current = data.has(key) ? (revisions.get(key) ?? "0") : null;
			if (current !== expected) return { applied: false };
			data.set(key, value);
			revisions.set(key, String(++n));
			return { applied: true };
		},
	};
	return { ctx: { kv } as unknown as PluginContext, data };
}

describe("updateKv", () => {
	it("writes through compare-and-set", async () => {
		const { ctx, data } = versionedCtx();
		expect(await updateKv<number>(ctx, "n", (cur) => (cur ?? 0) + 1)).toBe(true);
		expect(data.get("n")).toBe(1);
	});

	it("retries when compare-and-set loses, then merges the latest value", async () => {
		const { ctx, data } = versionedCtx();
		data.set("map", { keep: true });
		const kv = ctx.kv as {
			set: (key: string, value: unknown) => Promise<void>;
			compareAndSet: (
				key: string,
				expected: string | null,
				value: unknown,
			) => Promise<{ applied: boolean }>;
		};
		const cas = kv.compareAndSet.bind(kv);
		let sawStale = false;
		kv.compareAndSet = async (key, expected, value) => {
			if (!sawStale) {
				sawStale = true;
				await kv.set("map", { keep: true, other: 1 });
				return { applied: false };
			}
			return cas(key, expected, value);
		};

		expect(
			await updateKv<Record<string, unknown>>(ctx, "map", (cur) => ({
				...(cur ?? {}),
				mine: 2,
			})),
		).toBe(true);
		expect(data.get("map")).toEqual({ keep: true, other: 1, mine: 2 });
		expect(sawStale).toBe(true);
	});

	it("gives up after the attempt budget", async () => {
		const { ctx } = versionedCtx({ failFirst: 50 });
		expect(await updateKv<number>(ctx, "n", (cur) => (cur ?? 0) + 1, 3)).toBe(false);
	});

	it("falls back to read-then-write when the host has no versioned KV", async () => {
		const data = new Map<string, unknown>();
		const ctx = {
			kv: {
				get: async (key: string) => (data.has(key) ? data.get(key) : null),
				set: async (key: string, value: unknown) => void data.set(key, value),
			},
		} as unknown as PluginContext;
		expect(await updateKv<number>(ctx, "n", (cur) => (cur ?? 0) + 1)).toBe(true);
		expect(data.get("n")).toBe(1);
	});
});
