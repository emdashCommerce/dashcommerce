import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PluginContext, RouteContext } from "emdash";
import { renderToStaticMarkup } from "react-dom/server";
import { CustomerAccountRows } from "../src/admin/pages/CustomerDetailPage";
import { accountSinceLabel } from "../src/admin/pages/CustomersPage";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { Customer } from "../src/types";
import { ADMIN_USER, makeRouteContext } from "./helpers/route-harness";

const base: Customer = {
	id: "c1",
	email: "a@b.co",
	ordersCount: 0,
	totalSpent: {},
	acceptsMarketing: false,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
};
const withAccount: Customer = {
	...base,
	accountCreatedAt: "2026-12-17T10:00:00.000Z",
	lastSignInAt: "2026-12-18T10:00:00.000Z",
};

describe("admin customer accounts", () => {
	it("Customers shows when the account was made, or a dash", () => {
		expect(accountSinceLabel(withAccount, "en-GB")).toBe("Since 17 Dec 2026");
		expect(accountSinceLabel(base, "en-GB")).toBe("—");
	});

	it("the customer page shows account since and last sign-in", () => {
		const html = renderToStaticMarkup(
			<CustomerAccountRows customer={withAccount} locale="en-GB" />,
		);
		expect(html).toContain("Account since");
		expect(html).toContain("17 Dec 2026");
		expect(html).toContain("Last sign-in");
		expect(html).toContain("18 Dec 2026");
		const none = renderToStaticMarkup(<CustomerAccountRows customer={base} locale="en-GB" />);
		expect(none).toContain("No account");
	});

	it("Settings has the Customer accounts toggle and the email warning", () => {
		const src = readFileSync(
			fileURLToPath(new URL("../src/admin/pages/SettingsPage.tsx", import.meta.url)),
			"utf8",
		);
		expect(src).toContain('"customerAccountsEnabled"');
		expect(src).toContain(
			"Sign-in links need an email provider. Set one up under EmDash → Settings → Email.",
		);
	});

	it("admin/settings says whether email is set up", async () => {
		const { ctx } = makeRouteContext({});
		const get = async (c: PluginContext) => {
			const res = (await adminApiRoutes["admin/settings"].handler(
				{
					request: new Request("http://test/admin/settings"),
					user: ADMIN_USER,
				} as unknown as RouteContext,
				c,
			)) as Response;
			return (await res.json()) as Record<string, unknown>;
		};
		expect((await get(ctx))._emailConfigured).toBe(false);
		(ctx as unknown as { email: unknown }).email = { send: async () => {} };
		expect((await get(ctx))._emailConfigured).toBe(true);
	});
});
