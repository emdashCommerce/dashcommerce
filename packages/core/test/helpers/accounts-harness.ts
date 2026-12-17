import type { RouteContext } from "emdash";
import { makeRouteContext } from "./route-harness";

export interface SentEmail {
	to: string;
	subject: string;
	text: string;
	html: string;
}

/**
 * A route context with buyer accounts on, KV that supports read-then-
 * conditional-delete, captured emails, and a helper to call a route as a
 * browser would (cookie, Origin, IP).
 */
export function accountsHarness(
	opts: {
		accounts?: boolean;
		kv?: Record<string, unknown>;
		fetch?: (url: string, init?: RequestInit) => Promise<Response>;
		email?: boolean;
	} = {},
) {
	const h = makeRouteContext(
		{ "settings:customerAccountsEnabled": opts.accounts ?? true, ...opts.kv },
		opts.fetch,
	);
	const { ctx, kvStore } = h;
	const revisions = new Map<string, number>();
	let next = 1;
	const kv = (ctx as unknown as { kv: Record<string, unknown> }).kv;
	kv.set = async (key: string, value: unknown) => {
		kvStore.set(key, value);
		revisions.set(key, next++);
	};
	kv.getVersioned = async (key: string) =>
		kvStore.has(key)
			? { value: kvStore.get(key), revision: String(revisions.get(key) ?? 0) }
			: null;
	kv.compareAndDelete = async (key: string, revision: string) => {
		// Yield first so two callers can both read before either deletes.
		await Promise.resolve();
		if (!kvStore.has(key) || String(revisions.get(key) ?? 0) !== revision)
			return { applied: false };
		kvStore.delete(key);
		return { applied: true };
	};
	kv.compareAndSet = async (key: string, revision: string | null, value: unknown) => {
		await Promise.resolve();
		const current = kvStore.has(key) ? String(revisions.get(key) ?? 0) : null;
		if (current !== revision) return { applied: false };
		kvStore.set(key, value);
		revisions.set(key, next++);
		return { applied: true, revision: String(revisions.get(key)) };
	};
	// Honour orderBy, limit and cursor like the real host, so paging is tested.
	const rawStorage = (ctx as unknown as { storage: Record<string, Record<string, unknown>> })
		.storage;
	type Q = {
		where?: Record<string, unknown>;
		orderBy?: Record<string, "asc" | "desc">;
		limit?: number;
		cursor?: string;
	};
	(ctx as unknown as { storage: unknown }).storage = new Proxy(
		{},
		{
			get(_t, name: string) {
				const col = rawStorage[name] as Record<string, unknown> & {
					query: (
						q?: Q,
					) => Promise<{ items: Array<{ id: string; data: Record<string, unknown> }> }>;
				};
				return {
					...col,
					async query(q: Q = {}) {
						const { items } = await col.query({ where: q.where, orderBy: q.orderBy });
						const [[field, dir] = []] = Object.entries(q.orderBy ?? {});
						if (field) {
							items.sort((x, y) => {
								const a = String(x.data[field] ?? "");
								const b = String(y.data[field] ?? "");
								return dir === "desc" ? b.localeCompare(a) : a.localeCompare(b);
							});
						}
						const start = q.cursor ? Number(q.cursor) : 0;
						const limit = Math.min(q.limit ?? 50, 100);
						const page = items.slice(start, start + limit);
						const hasMore = start + limit < items.length;
						return { items: page, hasMore, ...(hasMore ? { cursor: String(start + limit) } : {}) };
					},
				};
			},
		},
	);
	(ctx as unknown as { plugin: unknown }).plugin = { id: "dashcommerce" };
	const sent: SentEmail[] = [];
	if (opts.email !== false) {
		(ctx as unknown as { email: unknown }).email = {
			async send(m: SentEmail) {
				sent.push(m);
			},
		};
	}
	(ctx as unknown as { site: unknown }).site = { url: "https://shop.example", name: "Test Store" };

	type Handler = { handler: (r: RouteContext, c: unknown) => Promise<unknown> };
	async function call(
		route: Handler,
		init: {
			method?: "GET" | "POST";
			input?: unknown;
			query?: string;
			cookie?: string;
			origin?: string | null;
			ip?: string | null;
		} = {},
	): Promise<Response> {
		const method = init.method ?? (init.input === undefined ? "GET" : "POST");
		const headers = new Headers();
		if (init.cookie) headers.set("cookie", `dashcommerce_account=${init.cookie}`);
		const origin = init.origin === undefined ? "https://shop.example" : init.origin;
		if (origin && method === "POST") headers.set("origin", origin);
		const request = new Request(
			`https://shop.example/_emdash/api/plugins/dashcommerce/x${init.query ?? ""}`,
			{
				method,
				headers,
			},
		);
		const routeCtx = {
			...(ctx as object),
			request,
			input: init.input,
			requestMeta: {
				ip: init.ip === undefined ? "198.51.100.1" : init.ip,
				userAgent: null,
				referer: null,
				geo: null,
			},
		} as unknown as RouteContext;
		return (await route.handler(routeCtx, ctx)) as Response;
	}

	return { ...h, sent, call };
}

/** A harness with one signed-in buyer; `cookie` is their session token. */
export async function signedIn(
	opts: Parameters<typeof accountsHarness>[0] & { email?: string } = {},
) {
	const { accountRoutes } = await import("../../src/routes/account");
	const h = accountsHarness(opts);
	const email = opts.email ?? "buyer@example.com";
	await h.call(accountRoutes["account/sign-in-link"], { input: { email } });
	const text = h.sent.at(-1)?.text ?? "";
	const token = new URL(text.match(/https?:\/\/\S+/)?.[0] ?? "").searchParams.get("token");
	const res = await h.call(accountRoutes["account/verify"], { input: { token } });
	const { sessionToken } = (await res.json()) as { sessionToken: string };
	const customerId = [...h.getCol("customers").entries()].find(
		([, c]) => (c as { email: string }).email === email,
	)?.[0] as string;
	return { ...h, cookie: sessionToken, customerId };
}
