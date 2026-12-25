/**
 * Which admin routes Editors may call. EmDash refuses a private plugin route
 * that declares no `permission` to anyone but an Admin, so every route an
 * Editor's page loads must declare `EDITOR_ROUTE_PERMISSION`. Admin-only
 * routes declare nothing.
 */

import { describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";
import { EDITOR_ROUTE_PERMISSION } from "../src/routes/route-permissions";
import { ROUTES, toNativeRoutes } from "../src/sandbox-entry";

const EDITOR_ROUTES = [
	"admin/orders",
	"admin/orders/item",
	"admin/orders/status",
	"admin/stock/set",
	"admin/customers",
	"admin/customers/item",
	"admin/coupons",
	"admin/coupons/item",
	"admin/products",
	"admin/variants",
	"admin/variants/item",
	"admin/shipping",
	"admin/shipping/zones",
	"admin/shipping/zones/item",
	"admin/shipping/check",
	"admin/shipping/methods",
	"admin/shipping/methods/item",
	"admin/shipping/classes",
	"admin/shipping/classes/item",
	"admin/tax/rates",
	"admin/tax/rates/item",
	"admin/subscriptions",
	"admin/reviews",
	"admin/reviews/moderate",
	"admin/vendors",
	"admin/vendors/item",
	"admin/vendors/payout-banks",
	"admin/reports/revenue",
	"admin/reports/top-products",
	"admin/reports/top-customers",
	"admin/reports/mrr",
	"admin/widgets/revenue-snapshot",
	"admin/widgets/low-stock-alerts",
	"admin/widgets/recent-orders",
	"admin/widgets/pending-reviews",
	"admin/widgets/failed-subscriptions",
	"admin/vendor-applications",
	"admin/settings",
	"admin/settings/validate",
	"admin/skins",
	"admin/counter/setup",
	"admin/counter/products",
	"admin/counter/sale",
	"admin/counter/status",
];

/** Admin-only throughout: no permission, so EmDash's `plugins:manage` default applies. */
const ADMIN_ONLY_ROUTES = [
	"admin/orders/refund",
	"admin/orders/refund-hold/discard",
	"admin/subscriptions/action",
	"admin/subscription-invoice/refunds",
	"admin/vendors/onboard-link",
	"admin/vendors/settings-link",
	"admin/vendors/payout-account",
	"admin/vendors/payout-account/resolve",
	"admin/vendors/refresh",
	"admin/vendors/payouts",
	"admin/vendor-applications/approve",
	"admin/vendor-applications/decline",
	"admin/vendor-applications/item",
	"admin/stripe/ping",
	"admin/payments/check-connection",
	"admin/skins/upload",
	"admin/skins/upload-zip",
	"admin/skins/delete",
	"admin/skins/activate",
	"admin/skins/colors",
	"admin/skins/options",
];

const native = toNativeRoutes(ROUTES);

describe("admin route permissions", () => {
	it("the editor permission is EmDash's plugins:read", () => {
		expect(EDITOR_ROUTE_PERMISSION).toBe("plugins:read");
	});

	it("every private route is either for Editors or Admin-only", () => {
		const privateRoutes = Object.entries(native)
			.filter(([, route]) => route.public !== true)
			.map(([name]) => name)
			.sort();
		expect(privateRoutes).toEqual([...EDITOR_ROUTES, ...ADMIN_ONLY_ROUTES].sort());
	});

	it("Editor routes declare the editor permission", () => {
		for (const name of EDITOR_ROUTES) {
			expect({ name, permission: native[name]?.permission }).toEqual({
				name,
				permission: EDITOR_ROUTE_PERMISSION,
			});
		}
	});

	it("Admin-only routes declare no permission", () => {
		for (const name of ADMIN_ONLY_ROUTES) {
			expect({ name, permission: native[name]?.permission }).toEqual({
				name,
				permission: undefined,
			});
		}
	});

	it("public routes declare no permission", () => {
		for (const [name, route] of Object.entries(native)) {
			if (route.public === true)
				expect({ name, permission: route.permission }).toEqual({ name, permission: undefined });
		}
	});
});

// ─── Through EmDash's own route policy ──────────────────────────────────────

type Dispatch = (args: {
	runtime: unknown;
	pluginId: string;
	path: string;
	request: Request;
	user?: { id: string; role: number } | null;
}) => Promise<Response>;

/** EmDash's `dispatchPluginApiRequest`, found by probing its dist chunk. */
async function loadDispatch(): Promise<Dispatch | null> {
	const dist = dirname(Bun.resolveSync("emdash", import.meta.dir));
	const files = [...new Bun.Glob("http-route-dispatch-*.mjs").scanSync({ cwd: dist })];
	if (files[0] === undefined) return null;
	const mod = (await import(join(dist, files[0]))) as Record<string, unknown>;
	const probe = {
		getPluginRouteMeta: () => ({ public: true }),
		handlePluginApiRoute: async () => ({ success: true as const, data: { probe: true } }),
	};
	for (const value of Object.values(mod)) {
		if (typeof value !== "function") continue;
		try {
			const out = await (value as Dispatch)({
				runtime: probe,
				pluginId: "dashcommerce",
				path: "probe",
				request: new Request("http://probe/", { method: "GET" }),
			});
			if (out instanceof Response && out.status === 200) {
				const body = (await out.json()) as { data?: { probe?: boolean } };
				if (body.data?.probe === true) return value as Dispatch;
			}
		} catch {
			// not dispatchPluginApiRequest
		}
	}
	return null;
}

const dispatch = await loadDispatch();
const EDITOR = { id: "editor-1", role: 40 };
const ADMIN = { id: "admin-1", role: 50 };

/** Call a route through EmDash's policy; the handler is stubbed. */
async function call(name: string, user: { id: string; role: number }) {
	let reached = false;
	const route = native[name];
	const runtime = {
		getPluginRouteMeta: () =>
			route
				? {
						public: route.public === true,
						...(route.permission ? { permission: route.permission } : {}),
					}
				: null,
		handlePluginApiRoute: async () => {
			reached = true;
			return { success: true as const, data: { ok: true } };
		},
	};
	const response = await (dispatch as Dispatch)({
		runtime,
		pluginId: "dashcommerce",
		path: name,
		request: new Request(`http://shop.test/_emdash/api/plugins/dashcommerce/${name}`, {
			method: "GET",
			headers: { "X-EmDash-Request": "1" },
		}),
		user,
	});
	return { status: response.status, reached };
}

/** EmDash 1.x has route permissions; 0.37 has neither them nor this dist chunk. */
const emdashMajor = Number(
	(require("emdash/package.json") as { version: string }).version.split(".")[0],
);

it("finds EmDash's route dispatch on EmDash 1.x", () => {
	if (emdashMajor >= 1) expect(dispatch).not.toBeNull();
});

describe.skipIf(dispatch === null)("EmDash's route policy", () => {
	it("lets an Editor reach the editor routes", async () => {
		for (const name of ["admin/orders", "admin/settings", "admin/widgets/recent-orders"]) {
			expect({ name, ...(await call(name, EDITOR)) }).toEqual({ name, status: 200, reached: true });
		}
	});

	it("refuses an Editor on Admin-only routes before the handler runs", async () => {
		for (const name of ["admin/orders/refund", "admin/stripe/ping", "admin/vendors/payouts"]) {
			expect({ name, ...(await call(name, EDITOR)) }).toEqual({
				name,
				status: 403,
				reached: false,
			});
		}
	});

	it("lets an Admin reach both", async () => {
		for (const name of ["admin/orders", "admin/orders/refund", "admin/vendors/payouts"]) {
			expect({ name, ...(await call(name, ADMIN)) }).toEqual({ name, status: 200, reached: true });
		}
	});
});
