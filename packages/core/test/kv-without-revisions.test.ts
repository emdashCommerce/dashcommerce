/**
 * EmDash 0.37 is still supported, and its KV has no versioned calls
 * (getVersioned, compareAndSet, compareAndDelete). Code that uses them
 * must fall back to a plain read and write there instead of crashing.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext } from "emdash";
import { getOrCreateSigningSecret } from "../src/downloads/tokens";
import { patchStorefrontSkinOptions } from "../src/skins/store";
import { reserveApplication } from "../src/vendors/applications";

function plainKvCtx(): PluginContext {
	const data = new Map<string, unknown>();
	const kv = {
		get: async (key: string) => (data.has(key) ? data.get(key) : null),
		set: async (key: string, value: unknown) => void data.set(key, value),
		delete: async (key: string) => data.delete(key),
		list: async () => [...data.entries()].map(([key, value]) => ({ key, value })),
	};
	return { kv } as unknown as PluginContext;
}

describe("KV without versioned calls (EmDash 0.37)", () => {
	it("creates the download signing secret once and keeps it", async () => {
		const ctx = plainKvCtx();
		const first = await getOrCreateSigningSecret(ctx, "secret:test");
		expect(first).toMatch(/^[0-9a-f]{64}$/);
		expect(await getOrCreateSigningSecret(ctx, "secret:test")).toBe(first);
	});

	it("still counts vendor applications against the per-network limit", async () => {
		const ctx = plainKvCtx();
		const results = [];
		for (let i = 0; i < 6; i++) results.push(await reserveApplication(ctx, "203.0.113.9"));
		expect(results.filter((r) => "release" in r).length).toBeGreaterThan(0);
		expect(results.some((r) => "error" in r)).toBe(true);
	});

	it("still writes storefrontSkinOptions", async () => {
		const ctx = plainKvCtx();
		const first = await patchStorefrontSkinOptions(ctx, (stored) => {
			stored.opted = { headerLayout: "stacked" };
		});
		expect(first).toEqual({ opted: { headerLayout: "stacked" } });
		const second = await patchStorefrontSkinOptions(ctx, (stored) => {
			stored["opted-b"] = { stickyHeader: true };
		});
		expect(second).toEqual({
			opted: { headerLayout: "stacked" },
			"opted-b": { stickyHeader: true },
		});
	});
});
