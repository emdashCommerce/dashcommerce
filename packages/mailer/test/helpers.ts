export function memoryStore(initial?: Record<string, Record<string, unknown>>) {
	const rows = new Map<string, Record<string, unknown>>(Object.entries(initial ?? {}));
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

export function adminUser() {
	return { role: 50 };
}

export function editorUser() {
	return { role: 20 };
}
