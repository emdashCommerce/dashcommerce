import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { composeApplicationReceived, composeVendorSettingsLink } from "../src/emails";
import { adminApiRoutes } from "../src/routes/admin-api";
import { validateSettingsKey } from "../src/settings/schema";
import type { Vendor } from "../src/types";
import { vendorApplicationMode } from "../src/vendors/applications";
import { ADMIN_USER, EDITOR_USER, makeRouteContext } from "./helpers/route-harness";

afterEach(() => {
	resetPaymentProviders();
	setSystemTime();
});

const CONNECT = {
	"settings:stripeSecretKey": "sk_test_x",
	"settings:connectEnabled": true,
	"settings:defaultCurrency": "KES",
};

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;
type Mail = { to: string; subject: string; text: string; html: string };

/** A store with the given settings, a mail outbox and the given vendors. */
function store(
	kv: Record<string, unknown> = CONNECT,
	options: { vendors?: Vendor[]; payoutCountries?: () => Promise<string[]> } = {},
) {
	registerPaymentProvider({
		...createMockPaymentProvider(),
		capabilities: { splits: true, coupons: true },
		...(options.payoutCountries ? { listPayoutCountries: options.payoutCountries } : {}),
	});
	const harness = makeRouteContext(kv);
	const mail: Mail[] = [];
	Object.assign(harness.ctx, {
		email: {
			async send(message: Mail) {
				mail.push(message);
			},
		},
	});
	for (const v of options.vendors ?? []) harness.getCol("vendors").set(v.id, v);
	const call = async (
		routes: Routes,
		path: string,
		init: { input?: unknown; method?: string; headers?: Record<string, string>; user?: unknown },
	) => {
		const res = (await routes[path.split("?")[0]!]!.handler(
			{
				...harness.ctx,
				input: init.input,
				user: init.user,
				request: new Request(`https://shop.example/${path}`, {
					method: init.method ?? "POST",
					headers: init.headers,
				}),
			} as RouteContext,
			harness.ctx as never,
		)) as Response;
		// biome-ignore lint/suspicious/noExplicitAny: route bodies are read loosely in assertions
		return { status: res.status, body: (await res.json()) as any };
	};
	const admin = (path: string, input: unknown, user: unknown = ADMIN_USER, method = "POST") =>
		call(adminApiRoutes as unknown as Routes, path, { input, user, method });
	return { ...harness, ctx: harness.ctx as unknown as PluginContext, mail, call, admin };
}

describe("the vendorApplications setting", () => {
	it("takes approve, open or closed", () => {
		expect(validateSettingsKey("vendorApplications", "open")).toEqual({ ok: true, value: "open" });
		const bad = validateSettingsKey("vendorApplications", "sometimes");
		expect(bad.ok).toBe(false);
		expect(!bad.ok && bad.error).toContain("approve, open, closed");
	});

	it("is the admin's to change", async () => {
		const s = store();
		const editor = await s.admin("admin/settings", { vendorApplications: "open" }, EDITOR_USER);
		expect(editor.status).toBe(403);
		const admin = await s.admin("admin/settings", { vendorApplications: "open" }, ADMIN_USER);
		expect(admin.status).toBe(200);
		expect(await s.ctx.kv.get("settings:vendorApplications")).toBe("open");
	});

	it("defaults to approve on a marketplace", async () => {
		expect(await vendorApplicationMode(store().ctx)).toBe("approve");
	});

	it("is closed on a store that is not a marketplace, whatever it says", async () => {
		const s = store({
			"settings:stripeSecretKey": "sk_test_x",
			"settings:vendorApplications": "open",
		});
		expect(await vendorApplicationMode(s.ctx)).toBe("closed");
	});
});

describe("vendor application emails", () => {
	const vendor = { name: "Ada <b>Crafts</b>", email: "ada@example.com" } as Vendor;
	const url = "https://shop.example/vendor/settings#token=abc";
	const expiresAt = Date.UTC(2026, 11, 24);

	it("tells an applicant their application arrived", () => {
		const mail = composeApplicationReceived({ shopName: "Ada Crafts", siteName: "Shop" });
		expect(mail.subject).toBe("We got your application to sell on Shop");
		expect(mail.text).toContain("Ada Crafts");
	});

	it("welcomes an approved vendor with their settings link", () => {
		const mail = composeVendorSettingsLink({
			vendor,
			url,
			expiresAt,
			siteName: "Shop",
			variant: "approved",
		});
		expect(mail.subject).toBe("You can start selling on Shop");
		expect(mail.html.split(url).length - 1).toBe(1);
		expect(mail.html).toContain("Ada &lt;b&gt;Crafts&lt;/b&gt;");
		expect(mail.text).toContain("do not forward it");
	});

	it("keeps the plain settings link email as it was", () => {
		const mail = composeVendorSettingsLink({ vendor, url, expiresAt, siteName: "Shop" });
		expect(mail.subject).toBe("Your seller settings on Shop");
	});
});
