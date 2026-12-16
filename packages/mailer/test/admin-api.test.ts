import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { adminApiRoutes } from "../src/admin-api";
import { SETTINGS_DOCUMENT_ID } from "../src/settings";
import { adminUser, editorUser, memoryStore } from "./helpers";

const SECRET = "admin-api-test-secret";

function makeCtx(store = memoryStore(), env: Record<string, string | undefined> = {}) {
	const fetches: Array<{ url: string; init?: RequestInit }> = [];
	const ctx = {
		plugin: { id: "dashcommerce-mailer", version: "0.0.0" },
		storage: { settings: store },
		env: { DASHCOMMERCE_SECRET_KEY: SECRET, ...env },
		http: {
			fetch: async (input: string | URL | Request, init?: RequestInit) => {
				fetches.push({ url: String(input), init });
				return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 });
			},
		},
		log: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
	} as unknown as PluginContext;
	return { ctx, store, fetches };
}

function route(
	method: string,
	path: string,
	opts: { user?: { role: number }; body?: unknown } = {},
): RouteContext {
	const req = new Request(`https://shop.test/_emdash/api/plugins/dashcommerce-mailer/${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		body: method === "GET" ? undefined : JSON.stringify(opts.body ?? {}),
	});
	return {
		request: req,
		input: opts.body ?? {},
		user: opts.user,
	} as unknown as RouteContext;
}

async function asJson(res: unknown) {
	expect(res).toBeInstanceOf(Response);
	const response = res as Response;
	return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("GET /settings", () => {
	it("returns source, env status, and no raw secrets", async () => {
		const { ctx } = makeCtx();
		const { status, body } = await asJson(
			await adminApiRoutes.settings.handler(route("GET", "settings"), ctx),
		);
		expect(status).toBe(200);
		expect(body.source).toBe("console");
		expect(body.configured).toBe(false);
		expect(body.settings).toBeNull();
		expect(JSON.stringify(body)).not.toContain(SECRET);
		expect((body.encryption as { ready: boolean }).ready).toBe(true);
		expect(body.emdash).toEqual({
			pluginId: "dashcommerce-mailer",
			hook: "email:deliver",
			settingsPath: "/_emdash/admin/settings/email",
		});
	});

	it("marks configured when env can send", async () => {
		const { ctx } = makeCtx(memoryStore(), {
			MAILER_PROVIDER: "resend",
			RESEND_API_KEY: "re_env",
			MAIL_FROM: "shop@example.com",
		});
		const { status, body } = await asJson(
			await adminApiRoutes.settings.handler(route("GET", "settings"), ctx),
		);
		expect(status).toBe(200);
		expect(body.source).toBe("env");
		expect(body.configured).toBe(true);
		expect(body.provider).toBe("resend");
	});
});

describe("PUT /settings", () => {
	it("refuses an editor", async () => {
		const { ctx } = makeCtx();
		const { status, body } = await asJson(
			await adminApiRoutes.settings.handler(
				route("PUT", "settings", { user: editorUser(), body: { provider: "console" } }),
				ctx,
			),
		);
		expect(status).toBe(403);
		expect((body.error as { code: string }).code).toBe("ADMIN_ONLY");
	});

	it("persists admin settings and masks the key on GET", async () => {
		const { ctx, store } = makeCtx();
		const put = await asJson(
			await adminApiRoutes.settings.handler(
				route("PUT", "settings", {
					user: adminUser(),
					body: {
						provider: "resend",
						fromEmail: "noreply@example.com",
						apiKey: "re_live_abcxyz4x9k",
					},
				}),
				ctx,
			),
		);
		expect(put.status).toBe(200);
		expect(put.body.ok).toBe(true);
		expect(put.body.source).toBe("admin");
		expect(put.body.configured).toBe(true);
		const saved = store.rows.get(SETTINGS_DOCUMENT_ID);
		expect(JSON.stringify(saved)).not.toContain("re_live_abcxyz4x9k");
		expect(
			(put.body.settings as { secrets: { apiKey: { preview: string } } }).secrets.apiKey.preview,
		).toBe("re_••••4x9k");

		const again = await asJson(
			await adminApiRoutes.settings.handler(
				route("PUT", "settings", {
					user: adminUser(),
					body: { fromName: "Shop" },
				}),
				ctx,
			),
		);
		expect(again.status).toBe(200);
		expect(
			(again.body.settings as { secrets: { apiKey: { hasSecret: boolean } } }).secrets.apiKey
				.hasSecret,
		).toBe(true);
		expect(store.rows.get(SETTINGS_DOCUMENT_ID)?.apiKeyEnc).toBe(saved?.apiKeyEnc);
	});

	it("fails closed when saving a key without DASHCOMMERCE_SECRET_KEY", async () => {
		const store = memoryStore();
		const ctx = {
			storage: { settings: store },
			env: {},
			http: { fetch: async () => new Response("{}", { status: 200 }) },
			log: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
		} as unknown as PluginContext;
		const { status, body } = await asJson(
			await adminApiRoutes.settings.handler(
				route("PUT", "settings", {
					user: adminUser(),
					body: { provider: "resend", apiKey: "re_x" },
				}),
				ctx,
			),
		);
		expect(status).toBe(400);
		expect(String(body.error)).toMatch(/DASHCOMMERCE_SECRET_KEY/);
	});
});

describe("POST /test", () => {
	it("refuses a missing user", async () => {
		const { ctx } = makeCtx();
		const { status } = await asJson(
			await adminApiRoutes.test.handler(
				route("POST", "test", { body: { to: "ada@example.com" } }),
				ctx,
			),
		);
		expect(status).toBe(403);
	});

	it("validates the recipient", async () => {
		const { ctx } = makeCtx();
		const { status, body } = await asJson(
			await adminApiRoutes.test.handler(
				route("POST", "test", { user: adminUser(), body: { to: "nope" } }),
				ctx,
			),
		);
		expect(status).toBe(400);
		expect(body.error).toMatch(/recipient/i);
	});

	it("sends through the resolved mailer", async () => {
		const { ctx, fetches } = makeCtx(memoryStore(), {
			MAILER_PROVIDER: "resend",
			RESEND_API_KEY: "re_env",
			MAIL_FROM: "shop@example.com",
		});
		const { status, body } = await asJson(
			await adminApiRoutes.test.handler(
				route("POST", "test", { user: adminUser(), body: { to: "ada@example.com" } }),
				ctx,
			),
		);
		expect(status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.provider).toBe("resend");
		expect(body.source).toBe("env");
		expect(fetches.length).toBe(1);
	});
});
