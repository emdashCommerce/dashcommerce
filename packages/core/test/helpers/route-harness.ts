/**
 * Drive core's real checkout and webhook routes against in-memory KV and
 * storage that enforce the same unique indexes as the database.
 */

import type { PluginContext, RouteContext } from "emdash";
import { isTrackedProduct, readLiveOnHand, recordStamp } from "../../src/inventory/stock";
import { normalizeProductFields } from "../../src/products/normalize";
import sandbox from "../../src/sandbox-entry";
import { DASHCOMMERCE_STORAGE } from "../../src/storage-collections";
import type { CartState } from "../../src/types";

type Row = Record<string, unknown>;

// A replacement gets a fresh revision even when the record is recreated.
export function versionedMap<T>(rows: Map<string, T>) {
	const revisions = new Map<string, string>();
	const write = (id: string, value: T) => {
		const revision = crypto.randomUUID();
		rows.set(id, value);
		revisions.set(id, revision);
		return revision;
	};
	return {
		write,
		async getVersioned(id: string) {
			if (!rows.has(id)) return null;
			return { value: rows.get(id), revision: revisions.get(id) ?? "initial" };
		},
		async compareAndSet(id: string, expected: string | null, value: T) {
			const current = await this.getVersioned(id);
			// Recheck against the map after reading so simultaneous requests cannot both win.
			const revision = rows.has(id) ? (revisions.get(id) ?? "initial") : null;
			if (revision !== expected || (current?.revision ?? null) !== revision)
				return { applied: false };
			return { applied: true, revision: write(id, value) };
		},
		async compareAndDelete(id: string, expected: string) {
			if (!rows.has(id) || (revisions.get(id) ?? "initial") !== expected) return { applied: false };
			rows.delete(id);
			revisions.delete(id);
			return { applied: true };
		},
	};
}

export function makeRouteContext(
	initialKv: Record<string, unknown>,
	fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = async () => {
		throw new Error("No outbound HTTP expected");
	},
) {
	const kvStore = new Map<string, unknown>(Object.entries(initialKv));
	const kvRevisions = new Map<string, string>();
	let kvRevision = 0;
	const collections = new Map<string, Map<string, Row>>();
	const getCol = (name: string) => {
		let col = collections.get(name);
		if (!col) {
			col = new Map();
			collections.set(name, col);
		}
		return col;
	};
	type Declared = { indexes?: Array<string | string[]>; uniqueIndexes?: string[] };
	const declared = (name: string): Declared | undefined =>
		(DASHCOMMERCE_STORAGE as Record<string, Declared>)[name];
	const uniqueIndexes = (name: string): string[] => declared(name)?.uniqueIndexes ?? [];
	/** EmDash refuses a `where` or `orderBy` on a field the collection doesn't index. */
	const assertIndexed = (name: string, fields: Row, verb = "query on"): void => {
		const decl = declared(name);
		if (!decl) return;
		const indexed = new Set([...(decl.indexes ?? []).flat(), ...(decl.uniqueIndexes ?? [])]);
		for (const field of Object.keys(fields)) {
			if (!indexed.has(field)) {
				throw new Error(`Cannot ${verb} non-indexed field '${field}'.`);
			}
		}
	};

	const storageVersions = new Map<string, ReturnType<typeof versionedMap<Row>>>();
	const storage = new Proxy(
		{},
		{
			get(_target, prop: string) {
				const col = getCol(prop);
				const versioned = storageVersions.get(prop) ?? versionedMap(col);
				storageVersions.set(prop, versioned);
				return {
					...versioned,
					async get(id: string) {
						return col.get(id) ?? null;
					},
					async put(id: string, data: Row) {
						for (const field of uniqueIndexes(prop)) {
							if (data[field] === undefined || data[field] === null) continue;
							for (const [otherId, other] of col) {
								if (otherId !== id && other[field] === data[field]) {
									throw new Error(`UNIQUE constraint failed: ${prop}.${field}`);
								}
							}
						}
						versioned.write(id, data);
					},
					async putMany(items: Array<{ id: string; data: Row }>) {
						for (const item of items) versioned.write(item.id, item.data);
					},
					async delete(id: string) {
						col.delete(id);
					},
					async query(opts?: { where?: Row; orderBy?: Row; limit?: number }) {
						const all = Array.from(col.entries()).map(([id, data]) => ({ id, data }));
						const where = opts?.where;
						if (where) assertIndexed(prop, where);
						if (opts?.orderBy) assertIndexed(prop, opts.orderBy, "order by");
						const matches = (value: unknown, wanted: unknown) => {
							const from = (wanted as { gte?: string } | null)?.gte;
							if (from === undefined) return value === wanted;
							return value !== undefined && value !== null && String(value) >= from;
						};
						const items = where
							? all.filter((item) =>
									Object.entries(where).every(([k, v]) => matches(item.data[k], v)),
								)
							: all;
						return { items, hasMore: false };
					},
					async count(where?: Row) {
						if (!where) return col.size;
						assertIndexed(prop, where);
						return [...col.values()].filter((data) =>
							Object.entries(where).every(([k, v]) => data[k] === v),
						).length;
					},
					async updateIf(
						id: string,
						args: {
							where: Row;
							set?: Row;
							delta?: Record<string, { inc?: number; dec?: number }>;
						},
					) {
						const row = col.get(id);
						if (!row) return { applied: false as const };
						for (const [k, v] of Object.entries(args.where)) {
							if (row[k] !== v) return { applied: false as const };
						}
						const next: Row = { ...row, ...(args.set ?? {}) };
						for (const [k, d] of Object.entries(args.delta ?? {})) {
							const base = typeof next[k] === "number" ? (next[k] as number) : 0;
							next[k] = base + (d.inc ?? 0) - (d.dec ?? 0);
						}
						versioned.write(id, next);
						return { applied: true as const, data: next };
					},
				};
			},
		},
	);

	const products = new Map<string, { id: string; status: string; data: Row }>([
		[
			"prod_ticket",
			{
				id: "prod_ticket",
				status: "published",
				data: {
					title: "Matchday ticket",
					type: "simple",
					prices: { KES: { amount: 150000 } },
					is_virtual: true,
					manage_stock: false,
				},
			},
		],
		[
			"prod_free",
			{
				id: "prod_free",
				status: "published",
				data: {
					title: "Free skin",
					type: "simple",
					prices: { KES: { amount: 0 } },
					is_virtual: true,
					is_downloadable: true,
					downloadable_files: [{ name: "skin.zip", url: "https://files.example/skin.zip" }],
					manage_stock: false,
				},
			},
		],
		[
			// A counter product whose stock is tracked.
			"prod_mug",
			{
				id: "prod_mug",
				status: "published",
				data: {
					title: "Club mug",
					type: "simple",
					prices: { KES: { amount: 80000 } },
					manage_stock: true,
					stock_quantity: 5,
				},
			},
		],
	]);

	const logs: Array<{ level: string; msg: string; meta?: unknown }> = [];
	const log =
		(level: string) =>
		(msg: string, meta?: unknown): void => {
			logs.push({ level, msg, meta });
		};

	const ctx = {
		kv: {
			async get<T>(key: string): Promise<T | null> {
				return (kvStore.get(key) as T) ?? null;
			},
			async set(key: string, value: unknown) {
				kvStore.set(key, value);
				kvRevisions.set(key, String(++kvRevision));
			},
			async delete(key: string) {
				kvStore.delete(key);
				kvRevisions.delete(key);
			},
			async getVersioned<T>(key: string) {
				if (!kvStore.has(key)) return null;
				return { value: kvStore.get(key) as T, revision: kvRevisions.get(key) ?? "initial" };
			},
			async compareAndSet(key: string, expected: string | null, value: unknown) {
				const current = kvStore.has(key) ? (kvRevisions.get(key) ?? "initial") : null;
				if (current !== expected) return { applied: false };
				kvStore.set(key, value);
				kvRevisions.set(key, String(++kvRevision));
				return { applied: true, revision: kvRevisions.get(key) };
			},
			async list(prefix = "") {
				return [...kvStore.entries()]
					.filter(([key]) => key.startsWith(prefix))
					.map(([key, value]) => ({ key, value }));
			},
		},
		storage,
		content: {
			/** `prod_ticket:<vendorId>` is the ticket as sold by that vendor. */
			async get(collection: string, id: string) {
				if (collection !== "products") return null;
				const [base, vendorId] = id.split(":");
				const product = products.get(base ?? id);
				if (!product || !vendorId) return product ?? null;
				return { ...product, id, data: { ...product.data, vendor_id: vendorId } };
			},
			async list(collection: string) {
				return { items: collection === "products" ? [...products.values()] : [], hasMore: false };
			},
		},
		http: { fetch: fetchImpl },
		site: { url: "https://shop.example", name: "Shop" },
		url: (p: string) => `https://shop.example${p}`,
		log: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
	} as unknown as PluginContext;

	return { ctx, getCol, kvStore, logs, products };
}

export function ticketCart(sessionId: string): CartState {
	const kes = (amount: number) => ({ amount, currency: "KES" });
	const address = { line1: "Ngong Road", city: "Nairobi", country: "KE" };
	return {
		sessionId,
		currency: "KES",
		customerEmail: "supporter@example.com",
		billingAddress: address,
		shippingAddress: address,
		items: [
			{
				lineId: "line_1",
				productId: "prod_ticket",
				quantity: 1,
				title: "Matchday ticket",
				isDigital: true,
				unitPrice: kes(150000),
				lineSubtotal: kes(150000),
			},
		],
		coupons: [],
		taxLines: [],
		subtotal: kes(150000),
		discountTotal: kes(0),
		shippingTotal: kes(0),
		taxTotal: kes(0),
		total: kes(150000),
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	} as unknown as CartState;
}

/** Start hosted checkout for a one-ticket cart; returns the draft id. */
export async function startCheckout(ctx: PluginContext, sessionId: string): Promise<string> {
	await ctx.kv.set(`cart:${sessionId}`, ticketCart(sessionId));
	const request = new Request("http://test/checkout/create-session", {
		method: "POST",
		headers: { "Content-Type": "application/json", Cookie: `dashcommerce_sid=${sessionId}` },
		body: JSON.stringify({ customerEmail: "supporter@example.com" }),
	});
	const routeCtx = {
		...ctx,
		request,
		input: { customerEmail: "supporter@example.com" },
	} as unknown as RouteContext;
	const res = (await sandbox.routes["checkout/create-session"].handler(routeCtx, ctx)) as Response;
	const body = (await res.json()) as { orderDraftId?: string; error?: string };
	if (!body.orderDraftId) throw new Error(`create-session failed: ${body.error ?? res.status}`);
	return body.orderDraftId;
}

export async function deliverWebhook(
	ctx: PluginContext,
	payload: string,
	headers: Record<string, string>,
	url = "http://test/checkout/webhook",
): Promise<Response> {
	const request = new Request(url, { method: "POST", headers, body: payload });
	const routeCtx = { ...ctx, request, input: payload } as unknown as RouteContext;
	try {
		return (await sandbox.routes["checkout/webhook"].handler(routeCtx, ctx)) as Response;
	} catch (err) {
		// EmDash turns a thrown route error into a 500.
		return new Response(JSON.stringify({ error: String(err) }), { status: 500 });
	}
}

/**
 * Signed-in callers as EmDash passes them to private plugin routes
 * (`ctx.user`). Roles are EmDash's numeric levels: EDITOR 40, ADMIN 50.
 */
export const ADMIN_USER = {
	id: "user_admin",
	email: "admin@example.com",
	name: "Admin",
	role: 50,
	createdAt: "2026-01-01T00:00:00.000Z",
};
export const EDITOR_USER = {
	...ADMIN_USER,
	id: "user_editor",
	email: "editor@example.com",
	name: "Editor",
	role: 40,
};

/** DashCommerce's live stock for a product, as checkout sees it. */
export async function liveStock(ctx: PluginContext, productId: string): Promise<number | null> {
	const record = await ctx.content?.get("products", productId);
	if (!record) return null;
	const fields = normalizeProductFields(record.data as Record<string, unknown>);
	if (!isTrackedProduct(fields)) return null;
	const stamp = recordStamp(record);
	return readLiveOnHand(ctx, productId, {
		contentQuantity: fields.stockQuantity,
		...(stamp ? { baselineAt: stamp } : {}),
	});
}
