/**
 * Skin routes (docs/specs/templates-and-skins.md §4).
 *
 *   GET  skins/css?id=<id>&v=<hash>   public: the skin's CSS as text/css
 *   GET  skins/colors?id=<id>&v=<hash> public: colour overrides as text/css
 *   GET  admin/skins                  Editors: built-in + uploaded skins
 *   POST admin/skins/upload           Admins: { manifest, css } JSON
 *   POST admin/skins/upload-zip       Admins: a skin zip (raw bytes)
 *   POST admin/skins/delete           Admins: { id } of an uploaded skin
 *   POST admin/skins/activate         Admins: { id } ("" restores the default)
 *   POST admin/skins/colors           Admins: { skinId, schemeId, overrides, activate? }
 *   POST admin/skins/options          Admins: { skinId, values, reset? }
 *
 * Uploaded CSS is validated (validate.ts), parsed and re-serialised with
 * postcss; only the re-serialised text is stored and served. It is only
 * ever served from `skins/css` as a separate `text/css` response with
 * `X-Content-Type-Options: nosniff`, never inlined into a page.
 */

import type { PluginContext, RouteContext } from "emdash";
import { type BrandFonts, isGoogleFont, parseBrandFonts } from "../astro/brand-fonts";
import {
	SCHEME_ID_PATTERN,
	buildSkinColorCss,
	defaultScheme,
	emptyColorSelection,
	parseColorSelection,
	sanitizeCssColor,
	sanitizeCssToken,
	skinColorCssHash,
} from "../astro/skin-colors";
import {
	ALLOW_SKIN_PREVIEW_SETTING,
	DEFAULT_SKIN_VALUE,
	SKIN_ID_PATTERN,
	STOREFRONT_SKIN_COLORS_SETTING,
	STOREFRONT_SKIN_OPTIONS_SETTING,
	STOREFRONT_SKIN_SETTING,
	skinCssHref,
} from "../astro/skin-contract";
import { parseSkinOptionsSetting, validateSkinOptionValues } from "../astro/skin-options";
import {
	type StoredSkin,
	deleteUploadedSkin,
	getSkinColorFields,
	getSkinCss,
	getSkinOptionDefs,
	isBuiltinSkin,
	listSkins,
	patchStorefrontSkinOptions,
	saveUploadedSkin,
	skinExists,
} from "../skins/store";
import { MAX_BYTES, MAX_MANIFEST_BYTES, validateSkin } from "../skins/validate";
import { MAX_ZIP_BYTES, readSkinZip } from "../skins/zip";
import { EDITOR_ROUTE_PERMISSION } from "./route-permissions";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function getCtx(routeCtx: RouteContext, _ctx?: PluginContext): PluginContext {
	return (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
}

/** EmDash's `Role.ADMIN`. */
const EMDASH_ADMIN_ROLE = 50;

function isAdmin(routeCtx: RouteContext): boolean {
	const role = routeCtx.user?.role;
	return typeof role === "number" && role >= EMDASH_ADMIN_ROLE;
}

function adminOnly(): Response {
	return json(
		{ error: { code: "ADMIN_ONLY", message: "Only an admin can change the store's skins." } },
		403,
	);
}

function byteLength(s: string): number {
	return new TextEncoder().encode(s).length;
}

/** A year: the URL changes with the CSS hash, so a matching `v` never goes stale. */
const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
/** No or old `v`: cache briefly so a re-upload shows up soon. */
const SHORT_CACHE = "public, max-age=60";

function notFoundCss(): Response {
	return new Response("/* skin not found */\n", {
		status: 404,
		headers: {
			"Content-Type": "text/css; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "no-store",
		},
	});
}

function cssResponse(css: string, cache: string, etag?: string): Response {
	return new Response(css, {
		status: 200,
		headers: {
			"Content-Type": "text/css; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": cache,
			...(etag ? { ETag: `"${etag}"` } : {}),
		},
	});
}

async function serveSkinColors(ctx: PluginContext, request: Request): Promise<Response> {
	const url = new URL(request.url);
	const id = url.searchParams.get("id") ?? "";
	if (!SKIN_ID_PATTERN.test(id)) return notFoundCss();
	const palette = (await getSkinColorFields(ctx, id)) ?? { colors: [], schemes: [] };
	const stored = parseColorSelection(
		await ctx.kv.get(`settings:${STOREFRONT_SKIN_COLORS_SETTING}`),
	);
	// The Customize tab's preview frame passes unsaved fonts; listed names only.
	const previewing = url.searchParams.has("heading") || url.searchParams.has("body");
	const selection = previewing
		? {
				...(stored?.skinId === id ? stored : emptyColorSelection(id)),
				fonts: parseBrandFonts({
					heading: url.searchParams.get("heading"),
					body: url.searchParams.get("body"),
				}),
			}
		: stored;
	const css = buildSkinColorCss(id, palette.colors, palette.schemes, selection);
	const hash = await skinColorCssHash(css);
	const v = url.searchParams.get("v");
	const body = css || "/* default scheme */\n";
	return cssResponse(body, v === hash ? IMMUTABLE_CACHE : SHORT_CACHE, hash);
}

async function serveSkinCss(ctx: PluginContext, request: Request): Promise<Response> {
	const url = new URL(request.url);
	const id = url.searchParams.get("id") ?? "";
	if (!SKIN_ID_PATTERN.test(id)) return notFoundCss();
	const skin = await getSkinCss(ctx, id);
	if (!skin) return notFoundCss();
	const v = url.searchParams.get("v");
	return new Response(skin.css, {
		status: 200,
		headers: {
			"Content-Type": "text/css; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": v === skin.hash ? IMMUTABLE_CACHE : SHORT_CACHE,
			ETag: `"${skin.hash}"`,
		},
	});
}

async function storeValidatedSkin(
	routeCtx: RouteContext,
	ctx: PluginContext,
	input: { manifest: unknown; css: unknown },
): Promise<Response> {
	const result = await validateSkin(input);
	if (!result.ok || !result.manifest || result.css === null || !result.hash) {
		return json(
			{
				error: "This skin can't be used. Fix the errors below and upload it again.",
				errors: result.errors,
				warnings: result.warnings,
			},
			422,
		);
	}
	const id = result.manifest.id;
	if (id === DEFAULT_SKIN_VALUE || isBuiltinSkin(id)) {
		return json(
			{
				error: `"${id}" is the id of a built-in skin. Give the uploaded skin its own id.`,
				errors: [`manifest: id "${id}" is reserved`],
				warnings: result.warnings,
			},
			422,
		);
	}
	const replaced = await skinExists(ctx, id);
	const user = routeCtx.user as { email?: string; id?: string } | undefined;
	const uploadedBy = user?.email || user?.id;
	const record: StoredSkin = {
		id,
		manifest: result.manifest,
		css: result.css,
		hash: result.hash,
		size: result.size ?? byteLength(result.css),
		uploadedAt: new Date().toISOString(),
		...(uploadedBy ? { uploadedBy } : {}),
	};
	await saveUploadedSkin(ctx, record);
	ctx.log.info("Skin uploaded", { id, hash: record.hash, replaced });
	return json({
		ok: true,
		replaced,
		warnings: result.warnings,
		skin: {
			id,
			source: "uploaded",
			manifest: record.manifest,
			hash: record.hash,
			size: record.size,
			uploadedAt: record.uploadedAt,
		},
	});
}

function readId(input: unknown): string | null {
	const id = (input as { id?: unknown } | null | undefined)?.id;
	return typeof id === "string" ? id.trim() : null;
}

export const skinsRoutes = {
	"skins/css": {
		public: true,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			serveSkinCss(getCtx(routeCtx, _c), routeCtx.request),
	},

	"skins/colors": {
		public: true,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			serveSkinColors(getCtx(routeCtx, _c), routeCtx.request),
	},

	"admin/skins": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const active = (await ctx.kv.get<string>(`settings:${STOREFRONT_SKIN_SETTING}`)) ?? "";
			const allowPreview =
				(await ctx.kv.get<boolean>(`settings:${ALLOW_SKIN_PREVIEW_SETTING}`)) === true;
			const colors = parseColorSelection(
				await ctx.kv.get(`settings:${STOREFRONT_SKIN_COLORS_SETTING}`),
			);
			const options = parseSkinOptionsSetting(
				await ctx.kv.get(`settings:${STOREFRONT_SKIN_OPTIONS_SETTING}`),
			);
			const skins = (await listSkins(ctx)).map((s) => ({
				...s,
				active: s.id === active,
				cssHref: skinCssHref(s.id, s.hash),
			}));
			return json({
				skins,
				activeSkin: skins.some((s) => s.active) ? active : "",
				colors,
				options,
				allowSkinPreview: allowPreview,
				canManage: isAdmin(routeCtx),
				limits: { cssBytes: MAX_BYTES, manifestBytes: MAX_MANIFEST_BYTES, zipBytes: MAX_ZIP_BYTES },
			});
		},
	},

	"admin/skins/upload": {
		methods: ["POST"],
		request: { body: "json", maxBytes: 256 * 1024 },
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly();
			const ctx = getCtx(routeCtx, _c);
			const body = (routeCtx.input ?? {}) as { manifest?: unknown; css?: unknown };
			let manifest = body.manifest;
			if (typeof manifest === "string") {
				if (byteLength(manifest) > MAX_MANIFEST_BYTES) {
					return json(
						{ error: "The manifest is over 16 KB.", errors: ["manifest is over 16 KB"] },
						413,
					);
				}
				try {
					manifest = JSON.parse(manifest);
				} catch (err) {
					const reason = err instanceof Error ? err.message : String(err);
					return json(
						{
							error: "dashcommerce-skin.json is not valid JSON.",
							errors: [`manifest is not valid JSON: ${reason}`],
						},
						422,
					);
				}
			} else if (
				manifest !== undefined &&
				byteLength(JSON.stringify(manifest)) > MAX_MANIFEST_BYTES
			) {
				return json(
					{ error: "The manifest is over 16 KB.", errors: ["manifest is over 16 KB"] },
					413,
				);
			}
			if (manifest === undefined) {
				return json({ error: "Send the skin's manifest.", errors: ["manifest is missing"] }, 400);
			}
			if (typeof body.css !== "string") {
				return json({ error: "Send the skin's CSS.", errors: ["css is missing"] }, 400);
			}
			if (byteLength(body.css) > MAX_BYTES) {
				const kb = (byteLength(body.css) / 1024).toFixed(1);
				return json(
					{ error: "The CSS is too large.", errors: [`CSS is ${kb} KB (limit 40 KB)`] },
					413,
				);
			}
			return storeValidatedSkin(routeCtx, ctx, { manifest, css: body.css });
		},
	},

	"admin/skins/upload-zip": {
		methods: ["POST"],
		request: { body: "bytes", maxBytes: MAX_ZIP_BYTES },
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly();
			const ctx = getCtx(routeCtx, _c);
			let bytes: Uint8Array | null = routeCtx.input instanceof Uint8Array ? routeCtx.input : null;
			if (!bytes) {
				// EmDash without declared request bodies: read the raw body ourselves.
				try {
					bytes = new Uint8Array(await routeCtx.request.clone().arrayBuffer());
				} catch {
					bytes = null;
				}
			}
			if (!bytes || bytes.byteLength === 0) {
				return json({ error: "Send the skin as a .zip file.", errors: ["empty upload"] }, 400);
			}
			const read = readSkinZip(bytes);
			if ("errors" in read) {
				return json(
					{ error: "This zip can't be used as a skin.", errors: read.errors, warnings: [] },
					422,
				);
			}
			return storeValidatedSkin(routeCtx, ctx, read);
		},
	},

	"admin/skins/delete": {
		methods: ["POST"],
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly();
			const ctx = getCtx(routeCtx, _c);
			const id = readId(routeCtx.input);
			if (!id || !SKIN_ID_PATTERN.test(id)) return json({ error: "Unknown skin." }, 404);
			if (isBuiltinSkin(id)) {
				return json({ error: "Built-in skins can't be deleted." }, 400);
			}
			const res = await deleteUploadedSkin(ctx, id);
			if (!res.deleted) return json({ error: "Unknown skin." }, 404);
			ctx.log.info("Skin deleted", { id, wasActive: res.wasActive });
			return json({ ok: true, wasActive: res.wasActive });
		},
	},

	"admin/skins/activate": {
		methods: ["POST"],
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly();
			const ctx = getCtx(routeCtx, _c);
			const raw = readId(routeCtx.input);
			if (raw === null) return json({ error: "Send the skin id to activate." }, 400);
			const id = raw === DEFAULT_SKIN_VALUE ? "" : raw;
			if (id !== "" && !(SKIN_ID_PATTERN.test(id) && (await skinExists(ctx, id)))) {
				return json({ error: `There is no skin "${raw}".` }, 404);
			}
			await ctx.kv.set(`settings:${STOREFRONT_SKIN_SETTING}`, id);
			ctx.log.info("Storefront skin changed", { id: id || "default" });
			return json({ ok: true, activeSkin: id });
		},
	},

	"admin/skins/colors": {
		methods: ["POST"],
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly();
			const ctx = getCtx(routeCtx, _c);
			const body = (routeCtx.input ?? {}) as {
				skinId?: unknown;
				schemeId?: unknown;
				overrides?: unknown;
				fonts?: unknown;
				activate?: unknown;
			};
			if (body.skinId === "" || body.skinId === null) {
				await ctx.kv.set(`settings:${STOREFRONT_SKIN_COLORS_SETTING}`, null);
				ctx.log.info("Storefront skin colours cleared");
				return json({ ok: true, colors: null });
			}
			if (typeof body.skinId !== "string" || !SKIN_ID_PATTERN.test(body.skinId)) {
				return json({ error: "Send a skin id." }, 400);
			}
			if (!(await skinExists(ctx, body.skinId))) {
				return json({ error: `There is no skin "${body.skinId}".` }, 404);
			}
			// A skin without colour tokens can still take brand fonts.
			const palette = (await getSkinColorFields(ctx, body.skinId)) ?? { colors: [], schemes: [] };
			const schemeId =
				body.schemeId === undefined || body.schemeId === null || body.schemeId === ""
					? (defaultScheme(palette.schemes)?.id ?? "")
					: body.schemeId;
			if (typeof schemeId !== "string" || (schemeId !== "" && !SCHEME_ID_PATTERN.test(schemeId))) {
				return json({ error: "schemeId is not a scheme id." }, 400);
			}
			if (
				schemeId &&
				palette.schemes.length > 0 &&
				!palette.schemes.some((s) => s.id === schemeId)
			) {
				return json({ error: `There is no scheme "${schemeId}" on this skin.` }, 400);
			}
			const allowed = new Set(palette.colors.map((t) => t.token));
			const overrides: Record<string, string> = {};
			if (body.overrides !== undefined) {
				if (
					body.overrides === null ||
					typeof body.overrides !== "object" ||
					Array.isArray(body.overrides)
				) {
					return json({ error: "overrides must be an object of token → colour." }, 400);
				}
				for (const [k, v] of Object.entries(body.overrides as Record<string, unknown>)) {
					const token = sanitizeCssToken(k);
					if (!token || !allowed.has(token)) {
						return json({ error: `Unknown colour token "${k}".` }, 400);
					}
					if (v === "" || v === null) continue;
					const color = sanitizeCssColor(v);
					if (!color) {
						return json(
							{ error: `Colour for ${token} must be hex, rgb() or hsl() — not arbitrary CSS.` },
							400,
						);
					}
					overrides[token] = color;
				}
			}
			// fonts: undefined keeps what this skin has saved; null or empty clears.
			let fonts: BrandFonts | undefined;
			if (body.fonts === undefined) {
				const stored = parseColorSelection(
					await ctx.kv.get(`settings:${STOREFRONT_SKIN_COLORS_SETTING}`),
				);
				fonts = stored?.skinId === body.skinId ? stored.fonts : undefined;
			} else if (body.fonts !== null) {
				if (typeof body.fonts !== "object" || Array.isArray(body.fonts)) {
					return json({ error: "fonts must be { heading, body }." }, 400);
				}
				const picked: BrandFonts = {};
				for (const slot of ["heading", "body"] as const) {
					const v = (body.fonts as Record<string, unknown>)[slot];
					if (v === undefined || v === null || v === "") continue;
					if (!isGoogleFont(v)) {
						return json(
							{ error: `"${String(v).slice(0, 60)}" is not a Google font in the list.` },
							400,
						);
					}
					picked[slot] = v;
				}
				fonts = picked.heading || picked.body ? picked : undefined;
			}
			const colors = { skinId: body.skinId, schemeId, overrides, ...(fonts ? { fonts } : {}) };
			const css = buildSkinColorCss(body.skinId, palette.colors, palette.schemes, colors);
			await ctx.kv.set(`settings:${STOREFRONT_SKIN_COLORS_SETTING}`, colors);
			ctx.log.info("Storefront skin colours changed", {
				skinId: body.skinId,
				schemeId,
				overrideCount: Object.keys(overrides).length,
			});
			// Activate with these changes: only after every check above passed.
			const activate = body.activate === true;
			if (activate) {
				await ctx.kv.set(`settings:${STOREFRONT_SKIN_SETTING}`, body.skinId);
				ctx.log.info("Storefront skin changed", { id: body.skinId });
			}
			return json({
				ok: true,
				colors,
				css,
				hash: await skinColorCssHash(css),
				...(activate ? { activeSkin: body.skinId } : {}),
			});
		},
	},

	"admin/skins/options": {
		methods: ["POST"],
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly();
			const ctx = getCtx(routeCtx, _c);
			const body = (routeCtx.input ?? {}) as {
				skinId?: unknown;
				values?: unknown;
				reset?: unknown;
			};
			const skinId = body.skinId;
			if (typeof skinId !== "string" || !SKIN_ID_PATTERN.test(skinId)) {
				return json({ error: "Send a skin id." }, 400);
			}
			if (!(await skinExists(ctx, skinId))) {
				return json({ error: `There is no skin "${skinId}".` }, 404);
			}
			const defs = await getSkinOptionDefs(ctx, skinId);
			if (defs.length === 0) {
				return json({ error: "This skin does not declare customisation options." }, 400);
			}
			if (body.reset === true) {
				const stored = await patchStorefrontSkinOptions(ctx, (map) => {
					delete map[skinId];
				});
				if (!stored) return json({ error: "Could not save options. Try again in a moment." }, 503);
				ctx.log.info("Storefront skin options reset", { skinId });
				return json({ ok: true, options: stored, values: {} });
			}
			const checked = validateSkinOptionValues(defs, body.values ?? {});
			if (!checked.ok) return json({ error: checked.error }, 400);
			const stored = await patchStorefrontSkinOptions(ctx, (map) => {
				if (Object.keys(checked.values).length === 0) delete map[skinId];
				else map[skinId] = checked.values;
			});
			if (!stored) return json({ error: "Could not save options. Try again in a moment." }, 503);
			if (!(await skinExists(ctx, skinId))) {
				await patchStorefrontSkinOptions(ctx, (map) => {
					delete map[skinId];
				});
				return json({ error: `There is no skin "${skinId}".` }, 404);
			}
			ctx.log.info("Storefront skin options changed", {
				skinId,
				count: Object.keys(checked.values).length,
			});
			return json({ ok: true, options: stored, values: checked.values });
		},
	},
};
