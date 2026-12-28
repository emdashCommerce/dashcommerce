/**
 * Skin routes: serving CSS, listing, uploading (JSON and zip), deleting and
 * activating, and the storefront skin settings.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginContext, RouteContext } from "emdash";
import { strToU8, zipSync } from "fflate";
import { BUILTIN_SKINS } from "../src/astro/skins-builtin.generated";
import { ROUTES } from "../src/sandbox-entry";
import { BUILTIN_SKIN_CSS } from "../src/skins/builtin-css.generated";
import { makeRouteContext } from "./helpers/route-harness";

const here = fileURLToPath(new URL(".", import.meta.url));
const skinsRoot = resolve(here, "../../../docs/specs/skins");

const ADMIN = { id: "u_admin", email: "admin@example.com", role: 50 };
const EDITOR = { id: "u_editor", email: "editor@example.com", role: 40 };

function calmCopy(id: string) {
	const manifest = JSON.parse(readFileSync(join(skinsRoot, "calm/dashcommerce-skin.json"), "utf8"));
	const css = readFileSync(join(skinsRoot, "calm/skin.css"), "utf8").replaceAll(
		'html[data-skin="calm"]',
		`html[data-skin="${id}"]`,
	);
	return { manifest: { ...manifest, id, name: `Calm copy ${id}` }, css };
}

function setup(kv: Record<string, unknown> = {}) {
	const h = makeRouteContext(kv);
	async function call(
		name: string,
		opts: { method?: string; url?: string; input?: unknown; user?: unknown } = {},
	): Promise<Response> {
		const route = ROUTES[name];
		if (!route) throw new Error(`no route ${name}`);
		const url = opts.url ?? `https://shop.example/_emdash/api/plugins/dashcommerce/${name}`;
		const request = new Request(url, { method: opts.method ?? (opts.input ? "POST" : "GET") });
		const routeCtx = Object.assign(Object.create(h.ctx as object), {
			request,
			input: opts.input,
			user: opts.user,
		}) as RouteContext;
		return (await route.handler(routeCtx, routeCtx as unknown as PluginContext)) as Response;
	}
	return { ...h, call };
}

describe("skins/css", () => {
	const calm = BUILTIN_SKINS[0];
	if (!calm) throw new Error("no built-in skins");

	it("serves a built-in skin as text/css with nosniff and a year's cache for the current hash", async () => {
		const { call } = setup();
		const res = await call("skins/css", {
			url: `https://shop.example/x/skins/css?id=calm&v=${calm.hash}`,
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
		expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(res.headers.get("Cache-Control")).toContain("immutable");
		expect(await res.text()).toBe(BUILTIN_SKIN_CSS.calm ?? "");
	});

	it("caches briefly when v is missing or stale", async () => {
		const { call } = setup();
		for (const q of ["id=calm", "id=calm&v=0000000000000000"]) {
			const res = await call("skins/css", { url: `https://shop.example/x/skins/css?${q}` });
			expect(res.status).toBe(200);
			expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
		}
	});

	it("answers 404 for unknown and malformed ids", async () => {
		const { call } = setup();
		for (const id of ["nope", "../etc", "", "A"]) {
			const res = await call("skins/css", {
				url: `https://shop.example/x/skins/css?id=${encodeURIComponent(id)}`,
			});
			expect(res.status).toBe(404);
			expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
		}
	});
});

describe("upload, list, activate, delete", () => {
	it("stores a valid uploaded skin's re-serialised CSS and lists it", async () => {
		const h = setup();
		const skin = calmCopy("calm-copy");
		const res = await h.call("admin/skins/upload", {
			input: { manifest: JSON.stringify(skin.manifest), css: `/* by me */${skin.css}` },
			user: ADMIN,
		});
		const body = (await res.json()) as { ok: boolean; skin: { hash: string }; replaced: boolean };
		expect(res.status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.replaced).toBe(false);
		const row = h.getCol("skins").get("calm-copy") as { css: string; hash: string; id: string };
		expect(row.id).toBe("calm-copy");
		expect(row.css.includes("by me")).toBe(false);

		const css = await h.call("skins/css", {
			url: `https://shop.example/x/skins/css?id=calm-copy&v=${row.hash}`,
		});
		expect(css.status).toBe(200);
		expect(await css.text()).toBe(row.css);

		const index = h.kvStore.get("settings:uploadedSkinsIndex") as Record<string, { hash: string }>;
		expect(index["calm-copy"]?.hash).toBe(row.hash);

		const list = (await (await h.call("admin/skins", { user: EDITOR })).json()) as {
			skins: Array<{ id: string; source: string; active: boolean }>;
			canManage: boolean;
		};
		expect(list.skins.map((s) => `${s.id}:${s.source}`)).toEqual([
			"calm:builtin",
			"bold:builtin",
			"precision:builtin",
			"calm-copy:uploaded",
		]);
		expect(list.canManage).toBe(false);
	});

	it("replaces a skin uploaded again with the same id", async () => {
		const h = setup();
		const skin = calmCopy("again");
		await h.call("admin/skins/upload", { input: skin, user: ADMIN });
		const res = await h.call("admin/skins/upload", {
			input: { ...skin, css: `${skin.css}html[data-skin="again"] .x{color:red}` },
			user: ADMIN,
		});
		expect(((await res.json()) as { replaced: boolean }).replaced).toBe(true);
		expect(h.getCol("skins").size).toBe(1);
	});

	it("rejects a bad skin with readable errors and stores nothing", async () => {
		const h = setup();
		const skin = calmCopy("bad-skin");
		const css = `${skin.css}
body { color: red }
html[data-skin="bad-skin"] .hero-bg-media { display: none }
html[data-skin="bad-skin"] a { color: red } </style><script>alert(1)</script>`;
		const res = await h.call("admin/skins/upload", {
			input: { manifest: skin.manifest, css },
			user: ADMIN,
		});
		expect(res.status).toBe(422);
		const body = (await res.json()) as { errors: string[] };
		expect(body.errors.some((e) => /not scoped/.test(e))).toBe(true);
		expect(body.errors.some((e) => /hero media/.test(e))).toBe(true);
		expect(body.errors.some((e) => /<\/style>/.test(e))).toBe(true);
		expect(h.getCol("skins").size).toBe(0);
	});

	it("refuses built-in ids, oversize CSS and non-admins", async () => {
		const h = setup();
		const calm = calmCopy("calm");
		let res = await h.call("admin/skins/upload", { input: calm, user: ADMIN });
		expect(res.status).toBe(422);
		res = await h.call("admin/skins/upload", {
			input: { ...calmCopy("big"), css: "x".repeat(41 * 1024) },
			user: ADMIN,
		});
		expect(res.status).toBe(413);
		res = await h.call("admin/skins/upload", {
			input: { manifest: JSON.stringify({ pad: "x".repeat(17 * 1024) }), css: "" },
			user: ADMIN,
		});
		expect(res.status).toBe(413);
		res = await h.call("admin/skins/upload", { input: calmCopy("ed"), user: EDITOR });
		expect(res.status).toBe(403);
		expect(h.getCol("skins").size).toBe(0);
	});

	it("accepts a zip with the manifest and CSS in a folder", async () => {
		const h = setup();
		const skin = calmCopy("zipped");
		const zip = zipSync({
			"zipped/dashcommerce-skin.json": strToU8(JSON.stringify(skin.manifest)),
			"zipped/skin.css": strToU8(skin.css),
			"zipped/README.md": strToU8("# hi"),
		});
		const res = await h.call("admin/skins/upload-zip", { input: zip, user: ADMIN });
		expect(res.status).toBe(200);
		expect(h.getCol("skins").has("zipped")).toBe(true);
	});

	it("explains a zip without a manifest", async () => {
		const h = setup();
		const zip = zipSync({ "skin.css": strToU8("a{}") });
		const res = await h.call("admin/skins/upload-zip", { input: zip, user: ADMIN });
		expect(res.status).toBe(422);
		expect(((await res.json()) as { errors: string[] }).errors).toEqual([
			"zip has no dashcommerce-skin.json",
		]);
	});

	it("activates built-in and uploaded skins, restores the default, and deletes", async () => {
		const h = setup();
		await h.call("admin/skins/upload", { input: calmCopy("mine"), user: ADMIN });

		let res = await h.call("admin/skins/activate", { input: { id: "bold" }, user: ADMIN });
		expect(res.status).toBe(200);
		expect(h.kvStore.get("settings:storefrontSkin")).toBe("bold");

		res = await h.call("admin/skins/activate", { input: { id: "missing" }, user: ADMIN });
		expect(res.status).toBe(404);
		expect(h.kvStore.get("settings:storefrontSkin")).toBe("bold");

		res = await h.call("admin/skins/activate", { input: { id: "mine" }, user: EDITOR });
		expect(res.status).toBe(403);

		await h.call("admin/skins/activate", { input: { id: "mine" }, user: ADMIN });
		expect(h.kvStore.get("settings:storefrontSkin")).toBe("mine");

		res = await h.call("admin/skins/delete", { input: { id: "bold" }, user: ADMIN });
		expect(res.status).toBe(400);

		res = await h.call("admin/skins/delete", { input: { id: "mine" }, user: ADMIN });
		expect(((await res.json()) as { wasActive: boolean }).wasActive).toBe(true);
		expect(h.kvStore.get("settings:storefrontSkin")).toBe("");
		expect(h.kvStore.get("settings:uploadedSkinsIndex")).toEqual({});

		res = await h.call("admin/skins/activate", { input: { id: "" }, user: ADMIN });
		expect(res.status).toBe(200);
	});
});

describe("storefront skin settings", () => {
	it("admin/settings validates storefrontSkin against known skins and is admin-only", async () => {
		const h = setup();
		let res = await h.call("admin/settings", {
			input: { storefrontSkin: "nope" },
			user: ADMIN,
		});
		expect(res.status).toBe(400);
		res = await h.call("admin/settings", {
			input: { storefrontSkin: "precision", allowSkinPreview: true },
			user: ADMIN,
		});
		expect(res.status).toBe(200);
		expect(h.kvStore.get("settings:storefrontSkin")).toBe("precision");
		expect(h.kvStore.get("settings:allowSkinPreview")).toBe(true);
		res = await h.call("admin/settings", { input: { allowSkinPreview: false }, user: EDITOR });
		expect(res.status).toBe(403);
		res = await h.call("admin/settings", { input: { uploadedSkinsIndex: {} }, user: ADMIN });
		expect(res.status).toBe(400);
	});
});

describe("skin colours", () => {
	it("GET admin/skins includes colors: null until a scheme is saved", async () => {
		const h = setup();
		const list = (await (await h.call("admin/skins", { user: EDITOR })).json()) as {
			colors: unknown;
			skins: Array<{ manifest: { schemes?: Array<{ id: string }> } }>;
		};
		expect(list.colors).toBeNull();
		expect(list.skins[0]?.manifest.schemes?.[0]?.id).toBe("default");
	});

	it("POST admin/skins/colors stores a sanitised selection and serves it", async () => {
		const h = setup();
		let res = await h.call("admin/skins/colors", {
			input: {
				skinId: "calm",
				schemeId: "linen-sage",
				overrides: { "--brand": "#112233", "--accent": "var(--x)" },
			},
			user: ADMIN,
		});
		expect(res.status).toBe(400);
		res = await h.call("admin/skins/colors", {
			input: {
				skinId: "calm",
				schemeId: "linen-sage",
				overrides: { "--brand": "#112233" },
			},
			user: ADMIN,
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			colors: { overrides: Record<string, string> };
			css: string;
		};
		expect(body.colors.overrides).toEqual({ "--brand": "#112233" });
		expect(body.css).toContain("--brand:#112233");
		expect(h.kvStore.get("settings:storefrontSkinColors")).toEqual({
			skinId: "calm",
			schemeId: "linen-sage",
			overrides: { "--brand": "#112233" },
		});

		const css = await h.call("skins/colors", {
			url: "https://shop.example/x/skins/colors?id=calm",
		});
		expect(css.status).toBe(200);
		expect(css.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
		expect(css.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(await css.text()).toContain("--brand:#112233");

		res = await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "nope" },
			user: ADMIN,
		});
		expect(res.status).toBe(400);
		res = await h.call("admin/skins/colors", { input: { skinId: "calm" }, user: EDITOR });
		expect(res.status).toBe(403);
	});

	it("activate: true saves the colours and switches the store's skin", async () => {
		const h = setup({ "settings:storefrontSkin": "bold" });
		const res = await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "linen-sage", overrides: {}, activate: true },
			user: ADMIN,
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as { activeSkin?: string }).activeSkin).toBe("calm");
		expect(h.kvStore.get("settings:storefrontSkin")).toBe("calm");
		expect(h.kvStore.get("settings:storefrontSkinColors")).toEqual({
			skinId: "calm",
			schemeId: "linen-sage",
			overrides: {},
		});
	});

	it("activate: true writes nothing when the colours are rejected or the user is not an admin", async () => {
		const h = setup({ "settings:storefrontSkin": "bold" });
		const bad = await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "nope", activate: true },
			user: ADMIN,
		});
		expect(bad.status).toBe(400);
		const editor = await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "linen-sage", activate: true },
			user: EDITOR,
		});
		expect(editor.status).toBe(403);
		expect(h.kvStore.get("settings:storefrontSkin")).toBe("bold");
		expect(h.kvStore.get("settings:storefrontSkinColors")).toBeUndefined();
	});
});

describe("brand fonts", () => {
	const fonts = { heading: "Playfair Display", body: "Lato" };

	it("stores listed fonts and serves them in skins/colors", async () => {
		const h = setup();
		const res = await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "", overrides: {}, fonts },
			user: ADMIN,
		});
		expect(res.status).toBe(200);
		expect((h.kvStore.get("settings:storefrontSkinColors") as { fonts: unknown }).fonts).toEqual(
			fonts,
		);
		const css = await h.call("skins/colors", {
			url: "https://shop.example/x/skins/colors?id=calm",
		});
		expect(await css.text()).toContain('--font-display:"Playfair Display"');
	});

	it("refuses an unlisted font and writes nothing", async () => {
		const h = setup();
		const res = await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "", overrides: {}, fonts: { heading: "Lato;}body{x" } },
			user: ADMIN,
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: string }).error).toContain("not a Google font");
		expect(h.kvStore.get("settings:storefrontSkinColors")).toBeUndefined();
	});

	it("a save without fonts keeps the saved fonts; fonts: null clears them", async () => {
		const h = setup();
		await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "", overrides: {}, fonts },
			user: ADMIN,
		});
		await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "linen-sage", overrides: {} },
			user: ADMIN,
		});
		const kept = h.kvStore.get("settings:storefrontSkinColors") as { fonts?: { heading?: string } };
		expect(kept.fonts?.heading).toBe("Playfair Display");
		await h.call("admin/skins/colors", {
			input: { skinId: "calm", schemeId: "linen-sage", overrides: {}, fonts: null },
			user: ADMIN,
		});
		expect("fonts" in (h.kvStore.get("settings:storefrontSkinColors") as object)).toBe(false);
	});

	it("a skin without colour tokens can save fonts but not colours", async () => {
		const h = setup();
		const skin = calmCopy("plain");
		const { colors: _c, schemes: _s, ...manifest } = skin.manifest;
		const up = await h.call("admin/skins/upload", {
			input: { manifest: JSON.stringify(manifest), css: skin.css },
			user: ADMIN,
		});
		expect(up.status).toBe(200);
		const ok = await h.call("admin/skins/colors", {
			input: { skinId: "plain", fonts: { body: "Lato" } },
			user: ADMIN,
		});
		expect(ok.status).toBe(200);
		const css = await h.call("skins/colors", {
			url: "https://shop.example/x/skins/colors?id=plain",
		});
		expect(await css.text()).toContain("--font-sans:");
		const bad = await h.call("admin/skins/colors", {
			input: { skinId: "plain", overrides: { "--bg": "#ffffff" } },
			user: ADMIN,
		});
		expect(bad.status).toBe(400);
	});

	it("skins/colors applies listed font params, for the preview frame", async () => {
		const h = setup();
		const css = await h.call("skins/colors", {
			url: "https://shop.example/x/skins/colors?id=calm&heading=Playfair%20Display&body=Nope",
		});
		const text = await css.text();
		expect(text).toContain('--font-display:"Playfair Display"');
		expect(text).not.toContain("--font-sans");
		expect(text).not.toContain("Nope");
	});
});

describe("skin options", () => {
	const options = [
		{
			id: "headerLayout",
			label: "Header layout",
			type: "select",
			attr: "data-header-layout",
			token: "--header-layout",
			default: "split",
			choices: [
				{ value: "split", label: "Split" },
				{ value: "stacked", label: "Stacked" },
			],
		},
		{
			id: "stickyHeader",
			label: "Sticky header",
			type: "toggle",
			attr: "data-sticky-header",
			default: false,
		},
	];

	it("GET admin/skins includes options: {} until a value is saved", async () => {
		const h = setup();
		const list = (await (await h.call("admin/skins", { user: EDITOR })).json()) as {
			options: unknown;
		};
		expect(list.options).toEqual({});
	});

	it("POST admin/skins/options stores sanitised values and resets them", async () => {
		const h = setup();
		const skin = calmCopy("opted");
		const up = await h.call("admin/skins/upload", {
			input: {
				manifest: JSON.stringify({ ...skin.manifest, options }),
				css: skin.css,
			},
			user: ADMIN,
		});
		expect(up.status).toBe(200);

		let res = await h.call("admin/skins/options", {
			input: { skinId: "opted", values: { headerLayout: "stacked", stickyHeader: true } },
			user: ADMIN,
		});
		expect(res.status).toBe(200);
		expect(h.kvStore.get("settings:storefrontSkinOptions")).toEqual({
			opted: { headerLayout: "stacked", stickyHeader: true },
		});
		const listed = (await (await h.call("admin/skins", { user: EDITOR })).json()) as {
			options: { opted?: unknown };
		};
		expect(listed.options.opted).toEqual({ headerLayout: "stacked", stickyHeader: true });

		res = await h.call("admin/skins/options", {
			input: { skinId: "opted", values: { headerLayout: "nope" } },
			user: ADMIN,
		});
		expect(res.status).toBe(400);
		expect(h.kvStore.get("settings:storefrontSkinOptions")).toEqual({
			opted: { headerLayout: "stacked", stickyHeader: true },
		});

		res = await h.call("admin/skins/options", {
			input: { skinId: "opted", values: { unknown: "x" } },
			user: ADMIN,
		});
		expect(res.status).toBe(400);

		res = await h.call("admin/skins/options", {
			input: { skinId: "opted", reset: true },
			user: ADMIN,
		});
		expect(res.status).toBe(200);
		expect(h.kvStore.get("settings:storefrontSkinOptions")).toEqual({});

		res = await h.call("admin/skins/options", {
			input: { skinId: "opted", values: { headerLayout: "stacked" } },
			user: EDITOR,
		});
		expect(res.status).toBe(403);
	});

	it("refuses options on a skin that does not declare them", async () => {
		const h = setup();
		const res = await h.call("admin/skins/options", {
			input: { skinId: "calm", values: { headerLayout: "split" } },
			user: ADMIN,
		});
		expect(res.status).toBe(400);
	});

	it("deleting an uploaded skin drops its option overrides", async () => {
		const h = setup();
		const skin = calmCopy("opted");
		await h.call("admin/skins/upload", {
			input: {
				manifest: JSON.stringify({ ...skin.manifest, options }),
				css: skin.css,
			},
			user: ADMIN,
		});
		await h.call("admin/skins/options", {
			input: { skinId: "opted", values: { headerLayout: "stacked" } },
			user: ADMIN,
		});
		await h.call("admin/skins/delete", { input: { id: "opted" }, user: ADMIN });
		expect(h.kvStore.get("settings:storefrontSkinOptions")).toEqual({});
	});

	it("retries a lost compare-and-set so two skins' options both land", async () => {
		const h = setup();
		for (const id of ["opted", "opted-b"]) {
			const skin = calmCopy(id);
			expect(
				(
					await h.call("admin/skins/upload", {
						input: { manifest: JSON.stringify({ ...skin.manifest, options }), css: skin.css },
						user: ADMIN,
					})
				).status,
			).toBe(200);
		}

		const kv = h.ctx.kv as {
			compareAndSet: (
				key: string,
				expected: string | null,
				value: unknown,
			) => Promise<{ applied: boolean }>;
		};
		const cas = kv.compareAndSet.bind(kv);
		let failedOnce = false;
		kv.compareAndSet = async (key, expected, value) => {
			if (key === "settings:storefrontSkinOptions" && !failedOnce) {
				failedOnce = true;
				return { applied: false };
			}
			return cas(key, expected, value);
		};

		const first = await h.call("admin/skins/options", {
			input: { skinId: "opted", values: { headerLayout: "stacked" } },
			user: ADMIN,
		});
		expect(first.status).toBe(200);
		expect(failedOnce).toBe(true);

		const [a, b] = await Promise.all([
			h.call("admin/skins/options", {
				input: { skinId: "opted", values: { stickyHeader: true } },
				user: ADMIN,
			}),
			h.call("admin/skins/options", {
				input: { skinId: "opted-b", values: { headerLayout: "stacked" } },
				user: ADMIN,
			}),
		]);
		expect(a.status).toBe(200);
		expect(b.status).toBe(200);
		expect(h.kvStore.get("settings:storefrontSkinOptions")).toEqual({
			opted: { stickyHeader: true },
			"opted-b": { headerLayout: "stacked" },
		});
	});

	it("keeps another skin's options when that save races a delete", async () => {
		const h = setup();
		for (const id of ["opted", "opted-b"]) {
			const skin = calmCopy(id);
			await h.call("admin/skins/upload", {
				input: { manifest: JSON.stringify({ ...skin.manifest, options }), css: skin.css },
				user: ADMIN,
			});
		}
		await h.call("admin/skins/options", {
			input: { skinId: "opted", values: { headerLayout: "stacked" } },
			user: ADMIN,
		});
		await h.call("admin/skins/options", {
			input: { skinId: "opted-b", values: { headerLayout: "split" } },
			user: ADMIN,
		});

		const [deleted, saved] = await Promise.all([
			h.call("admin/skins/delete", { input: { id: "opted" }, user: ADMIN }),
			h.call("admin/skins/options", {
				input: { skinId: "opted-b", values: { stickyHeader: true } },
				user: ADMIN,
			}),
		]);
		expect(deleted.status).toBe(200);
		expect(saved.status).toBe(200);
		expect(h.kvStore.get("settings:storefrontSkinOptions")).toEqual({
			"opted-b": { stickyHeader: true },
		});
	});

	it("returns 503 when compare-and-set never wins", async () => {
		const h = setup();
		const skin = calmCopy("opted");
		await h.call("admin/skins/upload", {
			input: { manifest: JSON.stringify({ ...skin.manifest, options }), css: skin.css },
			user: ADMIN,
		});
		const kv = h.ctx.kv as {
			compareAndSet: (
				key: string,
				expected: string | null,
				value: unknown,
			) => Promise<{ applied: boolean }>;
		};
		kv.compareAndSet = async () => ({ applied: false });
		const res = await h.call("admin/skins/options", {
			input: { skinId: "opted", values: { headerLayout: "stacked" } },
			user: ADMIN,
		});
		expect(res.status).toBe(503);
		expect(h.kvStore.get("settings:storefrontSkinOptions")).toBeUndefined();
	});
});
