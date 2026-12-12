import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { adminApiRoutes, publicRoutes } from "../src/admin-api";
import { SETTINGS_DOCUMENT_ID } from "../src/settings";

function memoryStore() {
	const rows = new Map<string, Record<string, unknown>>();
	return {
		rows,
		async get(id: string) {
			return rows.get(id) ?? null;
		},
		async put(id: string, data: Record<string, unknown>) {
			rows.set(id, data);
		},
	};
}

function makeCtx(env: Record<string, string | undefined> = {}) {
	const store = memoryStore();
	const fetches: Array<{ method: string; url: string }> = [];
	const ctx = {
		storage: { settings: store },
		env: { DASHCOMMERCE_SECRET_KEY: "nl-admin-secret", ...env },
		http: {
			fetch: async (input: string | URL | Request, init?: RequestInit) => {
				const method = (init?.method ?? "GET").toUpperCase();
				fetches.push({ method, url: String(input) });
				if (method === "GET") {
					return new Response(JSON.stringify({ token: "tok_1", fields: ["email"] }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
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
	const req = new Request(`https://shop.test/_emdash/api/plugins/dashcommerce-newsletter/${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(opts.body ?? {}),
	});
	return { request: req, input: opts.body ?? {}, user: opts.user } as unknown as RouteContext;
}

async function asJson(res: unknown) {
	expect(res).toBeInstanceOf(Response);
	const response = res as Response;
	return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("GET /settings", () => {
	it("returns env fallback status on a fresh install", async () => {
		const { ctx } = makeCtx();
		const { status, body } = await asJson(
			await adminApiRoutes.settings.handler(route("GET", "settings"), ctx),
		);
		expect(status).toBe(200);
		expect(body.source).toBe("none");
		expect(body.settings).toBeNull();
	});
});

describe("PUT /settings", () => {
	it("refuses an editor", async () => {
		const { ctx } = makeCtx();
		const { status } = await asJson(
			await adminApiRoutes.settings.handler(
				route("PUT", "settings", { user: { role: 20 }, body: { provider: "gudletter" } }),
				ctx,
			),
		);
		expect(status).toBe(403);
	});

	it("saves GudLetter settings for an admin", async () => {
		const { ctx, store } = makeCtx();
		const { status, body } = await asJson(
			await adminApiRoutes.settings.handler(
				route("PUT", "settings", {
					user: { role: 50 },
					body: {
						provider: "gudletter",
						formEndpoint: "https://gudletter.com/f/demo",
						enabled: true,
					},
				}),
				ctx,
			),
		);
		expect(status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.source).toBe("admin");
		expect(store.rows.get(SETTINGS_DOCUMENT_ID)?.formEndpoint).toBe("https://gudletter.com/f/demo");
	});
});

describe("POST /test", () => {
	it("refuses a missing user", async () => {
		const { ctx } = makeCtx();
		const { status } = await asJson(await adminApiRoutes.test.handler(route("POST", "test"), ctx));
		expect(status).toBe(403);
	});

	it("handshakes GudLetter without POSTing a subscriber", async () => {
		const { ctx, fetches } = makeCtx();
		await adminApiRoutes.settings.handler(
			route("PUT", "settings", {
				user: { role: 50 },
				body: {
					provider: "gudletter",
					formEndpoint: "https://gudletter.com/f/demo",
					enabled: true,
				},
			}),
			ctx,
		);
		const { status, body } = await asJson(
			await adminApiRoutes.test.handler(route("POST", "test", { user: { role: 50 } }), ctx),
		);
		expect(status).toBe(200);
		expect(body.ok).toBe(true);
		expect(fetches.every((f) => f.method === "GET")).toBe(true);
		expect(fetches[0]?.url).toBe("https://gudletter.com/f/demo/json");
	});

	it("validates a webhook URL without calling it", async () => {
		const { ctx, fetches } = makeCtx();
		await adminApiRoutes.settings.handler(
			route("PUT", "settings", {
				user: { role: 50 },
				body: { provider: "webhook", webhookUrl: "https://hooks.example.com/list", enabled: true },
			}),
			ctx,
		);
		fetches.length = 0;
		const { status, body } = await asJson(
			await adminApiRoutes.test.handler(route("POST", "test", { user: { role: 50 } }), ctx),
		);
		expect(status).toBe(200);
		expect(body.ok).toBe(true);
		expect(fetches.length).toBe(0);
	});
});

describe("POST /subscribe", () => {
	it("uses admin settings with env fallback", async () => {
		const { ctx } = makeCtx();
		await adminApiRoutes.settings.handler(
			route("PUT", "settings", {
				user: { role: 50 },
				body: {
					provider: "gudletter",
					formEndpoint: "https://gudletter.com/f/demo",
					enabled: true,
				},
			}),
			ctx,
		);
		const req = new Request("https://shop.test/subscribe", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "ada@example.com" }),
		});
		const res = (await publicRoutes.subscribe.handler(
			{ request: req, input: { email: "ada@example.com" } } as unknown as RouteContext,
			ctx,
		)) as Response;
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ ok: true });
	});
});
