/**
 * In-memory storage collection with the compare-and-set / updateIf
 * surface EmDash 1.x exposes, used by inventory tests.
 */

export function memoryCollection<T extends object>() {
	const rows = new Map<string, T>();
	const revisions = new Map<string, string>();

	function write(id: string, data: T): string {
		const revision = crypto.randomUUID();
		rows.set(id, data);
		revisions.set(id, revision);
		return revision;
	}

	function matchValue(actual: unknown, cond: unknown): boolean {
		if (cond !== null && typeof cond === "object" && !Array.isArray(cond)) {
			const c = cond as Record<string, unknown>;
			if (actual === undefined || actual === null) return false;
			const a = actual as number | string;
			if (c.gt !== undefined && !(a > (c.gt as number | string))) return false;
			if (c.gte !== undefined && !(a >= (c.gte as number | string))) return false;
			if (c.lt !== undefined && !(a < (c.lt as number | string))) return false;
			if (c.lte !== undefined && !(a <= (c.lte as number | string))) return false;
			if (c.gt === undefined && c.gte === undefined && c.lt === undefined && c.lte === undefined) {
				return actual === cond;
			}
			return true;
		}
		return (actual ?? null) === cond;
	}

	return {
		rows,
		async get(id: string): Promise<T | null> {
			return rows.get(id) ?? null;
		},
		async put(id: string, data: T): Promise<void> {
			write(id, data);
		},
		async delete(id: string): Promise<boolean> {
			const existed = rows.has(id);
			rows.delete(id);
			revisions.delete(id);
			return existed;
		},
		async getMany(ids: string[]): Promise<Map<string, T>> {
			const out = new Map<string, T>();
			for (const id of ids) {
				const row = rows.get(id);
				if (row) out.set(id, row);
			}
			return out;
		},
		async getVersioned(id: string) {
			if (!rows.has(id)) return null;
			return { value: rows.get(id) as T, revision: revisions.get(id) ?? "initial" };
		},
		async compareAndSet(id: string, expected: string | null, data: T) {
			const current = rows.has(id) ? (revisions.get(id) ?? "initial") : null;
			if (current !== expected) return { applied: false as const };
			return { applied: true as const, revision: write(id, data) };
		},
		async updateIf(
			id: string,
			args: {
				where: Record<string, unknown>;
				set?: Partial<T>;
				delta?: Record<string, { inc?: number; dec?: number }>;
			},
		) {
			const row = rows.get(id);
			if (!row) return { applied: false as const };
			for (const [k, v] of Object.entries(args.where)) {
				if (!matchValue((row as Record<string, unknown>)[k], v)) {
					return { applied: false as const };
				}
			}
			const next = { ...row, ...(args.set ?? {}) } as T;
			for (const [k, d] of Object.entries(args.delta ?? {})) {
				const base = typeof (next as Record<string, unknown>)[k] === "number"
					? ((next as Record<string, unknown>)[k] as number)
					: 0;
				(next as Record<string, unknown>)[k] = base + (d.inc ?? 0) - (d.dec ?? 0);
			}
			write(id, next);
			return { applied: true as const, data: next };
		},
		async query(opts?: { where?: Record<string, unknown>; limit?: number }) {
			const all = Array.from(rows.entries()).map(([id, data]) => ({ id, data }));
			const where = opts?.where;
			const items = where
				? all.filter((item) =>
						Object.entries(where).every(([k, v]) =>
							matchValue((item.data as Record<string, unknown>)[k], v),
						),
					)
				: all;
			return { items: items.slice(0, opts?.limit ?? 500), hasMore: false };
		},
		async count() {
			return rows.size;
		},
	};
}
