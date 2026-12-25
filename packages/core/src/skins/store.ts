/**
 * Skin records: the built-in skins (generated from docs/specs/skins) plus
 * skins uploaded in the admin, kept in the `skins` storage collection.
 *
 * The storefront reads skins at request time (spec §4.4) through plugin
 * settings, so every write here also refreshes the `uploadedSkinsIndex`
 * setting: what `getActiveSkin()` needs to link an uploaded skin (colour
 * scheme, CSS hash, fonts), without reading plugin storage from Astro.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { colorFieldsFrom } from "../astro/skin-colors";
import {
	STOREFRONT_SKIN_COLORS_SETTING,
	STOREFRONT_SKIN_OPTIONS_SETTING,
	STOREFRONT_SKIN_SETTING,
	type SkinLinkInfo,
	UPLOADED_SKINS_INDEX_SETTING,
} from "../astro/skin-contract";
import {
	type StorefrontSkinOptions,
	optionFieldsFrom,
	parseSkinOptionsSetting,
} from "../astro/skin-options";
import { BUILTIN_SKINS } from "../astro/skins-builtin.generated";
import { updateKv } from "../util/versioned-kv";
import { BUILTIN_SKIN_CSS } from "./builtin-css.generated";
import type { SkinManifest } from "./validate";

export const SKINS_COLLECTION = "skins";

export interface StoredSkin {
	id: string;
	manifest: SkinManifest;
	/** postcss re-serialised CSS: the only text served. */
	css: string;
	hash: string;
	size: number;
	uploadedAt: string;
	uploadedBy?: string;
}

export type SkinSource = "builtin" | "uploaded";

export interface SkinSummary {
	id: string;
	source: SkinSource;
	manifest: SkinManifest;
	hash: string;
	size: number;
	uploadedAt?: string;
	uploadedBy?: string;
}

export const BUILTIN_SKIN_IDS: ReadonlySet<string> = new Set(
	BUILTIN_SKINS.map((s) => s.manifest.id),
);

export function isBuiltinSkin(id: string): boolean {
	return BUILTIN_SKIN_IDS.has(id);
}

function skinsCollection(ctx: PluginContext): StorageCollection<StoredSkin> {
	return (ctx.storage as unknown as Record<string, StorageCollection<StoredSkin>>)[
		SKINS_COLLECTION
	] as StorageCollection<StoredSkin>;
}

export async function listUploadedSkins(ctx: PluginContext): Promise<StoredSkin[]> {
	const col = skinsCollection(ctx);
	const out: StoredSkin[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < 50; page++) {
		const res = await col.query({ limit: 100, ...(cursor ? { cursor } : {}) });
		for (const item of res.items) out.push(item.data);
		if (!res.hasMore || !res.cursor) break;
		cursor = res.cursor;
	}
	return out.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
}

/** Built-in skins first (in their display order), then uploaded skins by name. */
export async function listSkins(ctx: PluginContext): Promise<SkinSummary[]> {
	const builtins: SkinSummary[] = BUILTIN_SKINS.map((s) => ({
		id: s.manifest.id,
		source: "builtin",
		manifest: s.manifest as SkinManifest,
		hash: s.hash,
		size: s.size,
	}));
	const uploaded: SkinSummary[] = (await listUploadedSkins(ctx)).map((s) => ({
		id: s.id,
		source: "uploaded",
		manifest: s.manifest,
		hash: s.hash,
		size: s.size,
		uploadedAt: s.uploadedAt,
		...(s.uploadedBy ? { uploadedBy: s.uploadedBy } : {}),
	}));
	return [...builtins, ...uploaded];
}

/** The CSS to serve for a skin id, or null when no such skin exists. */
export async function getSkinCss(
	ctx: PluginContext,
	id: string,
): Promise<{ css: string; hash: string } | null> {
	const builtin = BUILTIN_SKINS.find((s) => s.manifest.id === id);
	if (builtin) {
		const css = BUILTIN_SKIN_CSS[id];
		return css === undefined ? null : { css, hash: builtin.hash };
	}
	const row = await skinsCollection(ctx).get(id);
	return row ? { css: row.css, hash: row.hash } : null;
}

export async function skinExists(ctx: PluginContext, id: string): Promise<boolean> {
	if (isBuiltinSkin(id)) return true;
	return (await skinsCollection(ctx).get(id)) !== null;
}

/** Colour tokens and schemes a skin exposes, or null when it has none. */
export async function getSkinColorFields(
	ctx: PluginContext,
	id: string,
): Promise<NonNullable<ReturnType<typeof colorFieldsFrom>> | null> {
	const builtin = BUILTIN_SKINS.find((s) => s.manifest.id === id);
	if (builtin) return colorFieldsFrom(builtin.manifest);
	const row = await skinsCollection(ctx).get(id);
	return row ? colorFieldsFrom(row.manifest) : null;
}

/** Customisation options a skin exposes (empty when it has none). */
export async function getSkinOptionDefs(
	ctx: PluginContext,
	id: string,
): Promise<ReturnType<typeof optionFieldsFrom>> {
	const builtin = BUILTIN_SKINS.find((s) => s.manifest.id === id);
	if (builtin) return optionFieldsFrom(builtin.manifest);
	const row = await skinsCollection(ctx).get(id);
	return row ? optionFieldsFrom(row.manifest) : [];
}

/** Rebuild the storefront's index of uploaded skins from storage. */
export async function syncUploadedSkinsIndex(ctx: PluginContext): Promise<void> {
	const index: Record<string, SkinLinkInfo> = {};
	for (const s of await listUploadedSkins(ctx)) {
		const palette = colorFieldsFrom(s.manifest);
		const options = optionFieldsFrom(s.manifest);
		index[s.id] = {
			colorScheme: s.manifest.colorScheme,
			hash: s.hash,
			...(s.manifest.fonts ? { fonts: s.manifest.fonts } : {}),
			...(palette ? { colors: palette.colors, schemes: palette.schemes } : {}),
			...(options.length > 0 ? { options } : {}),
		};
	}
	await ctx.kv.set(`settings:${UPLOADED_SKINS_INDEX_SETTING}`, index);
}

export async function saveUploadedSkin(ctx: PluginContext, skin: StoredSkin): Promise<void> {
	await skinsCollection(ctx).put(skin.id, skin);
	await syncUploadedSkinsIndex(ctx);
}

function optionsSettingKey(): string {
	return `settings:${STOREFRONT_SKIN_OPTIONS_SETTING}`;
}

/**
 * Patch `storefrontSkinOptions` with compare-and-set (EmDash 1.x) so two
 * writers of different skin ids cannot clobber each other. Returns the
 * map that landed, or null when the key stayed too busy to win.
 */
export async function patchStorefrontSkinOptions(
	ctx: PluginContext,
	mutate: (stored: StorefrontSkinOptions) => void,
): Promise<StorefrontSkinOptions | null> {
	let written: StorefrontSkinOptions = {};
	const applied = await updateKv<StorefrontSkinOptions>(ctx, optionsSettingKey(), (current) => {
		const stored = parseSkinOptionsSetting(current);
		mutate(stored);
		written = stored;
		return stored;
	});
	return applied ? written : null;
}

/**
 * Delete an uploaded skin. When it was the active skin the store goes back
 * to the template's default look.
 */
export async function deleteUploadedSkin(
	ctx: PluginContext,
	id: string,
): Promise<{ deleted: boolean; wasActive: boolean }> {
	const col = skinsCollection(ctx);
	if ((await col.get(id)) === null) return { deleted: false, wasActive: false };
	await col.delete(id);
	const active = await ctx.kv.get<string>(`settings:${STOREFRONT_SKIN_SETTING}`);
	const wasActive = active === id;
	if (wasActive) await ctx.kv.set(`settings:${STOREFRONT_SKIN_SETTING}`, "");
	const colors = await ctx.kv.get<{ skinId?: unknown }>(
		`settings:${STOREFRONT_SKIN_COLORS_SETTING}`,
	);
	if (colors && colors.skinId === id) {
		await ctx.kv.set(`settings:${STOREFRONT_SKIN_COLORS_SETTING}`, null);
	}
	await patchStorefrontSkinOptions(ctx, (stored) => {
		delete stored[id];
	});
	await syncUploadedSkinsIndex(ctx);
	return { deleted: true, wasActive };
}
