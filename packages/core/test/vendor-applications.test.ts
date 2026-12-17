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
import { vendorSettingsRoutes } from "../src/routes/vendor-settings";
import type { Vendor, VendorApplication } from "../src/types";
import { vendorApplicationMode } from "../src/vendors/applications";
import { ADMIN_USER, EDITOR_USER, makeRouteContext } from "./helpers/route-harness";

afterEach(() => {
	resetPaymentProviders();
	setSystemTime();
});

/** A marketplace on the mock provider, which splits payments between sellers. */
const MOCK = {
	"settings:paymentProvider": "mock",
	"settings:mockSecretKey": "mock-secret-key",
	"settings:defaultCurrency": "KES",
};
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

/** An application as the storefront form saves it. */
function application(id: string, overrides: Partial<VendorApplication> = {}): VendorApplication {
	return {
		id,
		shopName: `Shop ${id}`,
		email: `${id}@example.com`,
		payoutCountry: "KE",
		sells: "Hand-thrown pottery and mugs",
		website: `https://${id}.example.com`,
		status: "pending",
		createdAt: "2026-12-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
		...overrides,
	};
}

function withApplications(
	apps: VendorApplication[],
	kv: Record<string, unknown> = CONNECT,
	options: Parameters<typeof store>[1] = {},
) {
	const s = store(kv, options);
	for (const a of apps) s.getCol("vendor_applications").set(a.id, a);
	return s;
}

const vendorsOf = (s: ReturnType<typeof store>) => [...s.getCol("vendors").values()] as Vendor[];
const appOf = (s: ReturnType<typeof store>, id: string) =>
	s.getCol("vendor_applications").get(id) as VendorApplication | undefined;

describe("approving an application", () => {
	it("creates a vendor who is not ready to sell, with a working settings link", async () => {
		const s = withApplications([application("a1")]);
		const res = await s.admin("admin/vendor-applications/approve", { id: "a1" });
		expect(res.status).toBe(200);
		expect(res.body.emailed).toBe(true);
		const [v] = vendorsOf(s);
		expect(vendorsOf(s)).toHaveLength(1);
		expect(v?.name).toBe("Shop a1");
		expect(v?.email).toBe("a1@example.com");
		expect(v?.onboardingStatus).toBe("pending");
		expect(appOf(s, "a1")).toMatchObject({
			status: "approved",
			vendorId: v?.id,
			linkEmailed: true,
		});

		expect(s.mail).toHaveLength(1);
		expect(s.mail[0]?.subject).toBe(`You can start selling on ${s.ctx.site.name}`);
		const token = String(res.body.url).split("#token=")[1] as string;
		const settings = await s.call(vendorSettingsRoutes as never, "vendor/settings", {
			method: "GET",
			headers: { "X-Vendor-Token": token },
		});
		expect(settings.status).toBe(200);
		expect(settings.body.sellBlock).toBe("no_payout_account");
	});

	it("creates one vendor when approved twice", async () => {
		const s = withApplications([application("a1")]);
		const [first, second] = await Promise.all([
			s.admin("admin/vendor-applications/approve", { id: "a1" }),
			s.admin("admin/vendor-applications/approve", { id: "a1" }),
		]);
		expect([first.status, second.status].sort()).toEqual([200, 409]);
		expect(vendorsOf(s)).toHaveLength(1);
	});

	it("refuses when that email became a vendor's meanwhile", async () => {
		const s = withApplications([application("a1")]);
		s.getCol("vendors").set("v9", {
			id: "v9",
			name: "Hand-made",
			email: "a1@example.com",
		} as Vendor);
		const res = await s.admin("admin/vendor-applications/approve", { id: "a1" });
		expect(res.status).toBe(409);
		expect(res.body.error).toBe("A vendor with this email already exists");
		expect(appOf(s, "a1")?.status).toBe("pending");
	});

	it("drops a country the provider no longer pays in", async () => {
		const s = withApplications([application("a1", { payoutCountry: "ZZ" })], MOCK, {
			payoutCountries: async () => ["KE"],
		});
		await s.admin("admin/vendor-applications/approve", { id: "a1" });
		expect(vendorsOf(s)[0]?.payoutCountry).toBeUndefined();
	});

	it("keeps the approval and hands back the link when the email fails", async () => {
		const s = withApplications([application("a1")]);
		Object.assign(s.ctx, {
			email: {
				async send() {
					throw new Error("smtp down");
				},
			},
		});
		const res = await s.admin("admin/vendor-applications/approve", { id: "a1" });
		expect(res.status).toBe(200);
		expect(res.body.emailed).toBe(false);
		expect(String(res.body.url)).toContain("/vendor/settings#token=");
		expect(appOf(s, "a1")).toMatchObject({ status: "approved", linkEmailed: false });
	});

	it("answers 404 for an application that does not exist", async () => {
		const res = await store().admin("admin/vendor-applications/approve", { id: "nope" });
		expect(res.status).toBe(404);
	});
});

describe("declining and deleting applications", () => {
	it("declines without an email", async () => {
		const s = withApplications([application("a1")]);
		const res = await s.admin("admin/vendor-applications/decline", { id: "a1" });
		expect(res.status).toBe(200);
		expect(appOf(s, "a1")?.status).toBe("declined");
		expect(s.mail).toHaveLength(0);
		expect(vendorsOf(s)).toHaveLength(0);
	});

	it("will not decline an approved application", async () => {
		const s = withApplications([application("a1", { status: "approved" })]);
		expect((await s.admin("admin/vendor-applications/decline", { id: "a1" })).status).toBe(409);
	});

	it("deletes an application", async () => {
		const s = withApplications([application("a1", { status: "declined" })]);
		const res = await s.admin(
			"admin/vendor-applications/item?id=a1",
			undefined,
			ADMIN_USER,
			"DELETE",
		);
		expect(res.status).toBe(200);
		expect(appOf(s, "a1")).toBeUndefined();
	});

	it("leaves approve, decline and delete to an admin", async () => {
		const s = withApplications([application("a1")]);
		for (const [path, method] of [
			["admin/vendor-applications/approve", "POST"],
			["admin/vendor-applications/decline", "POST"],
			["admin/vendor-applications/item?id=a1", "DELETE"],
		] as const) {
			expect((await s.admin(path, { id: "a1" }, EDITOR_USER, method)).status).toBe(403);
		}
		expect(appOf(s, "a1")?.status).toBe("pending");
	});
});

describe("listing applications", () => {
	// The harness does not sort, so newest-first is left to the storage's orderBy.
	it("shows pending ones, with the pending count", async () => {
		const s = withApplications([
			application("old", { createdAt: "2026-12-01T00:00:00Z" }),
			application("new", { createdAt: "2026-12-10T00:00:00Z" }),
			application("no", { status: "declined" }),
		]);
		const res = await s.admin("admin/vendor-applications", undefined, EDITOR_USER, "GET");
		expect(res.status).toBe(200);
		expect(res.body.items.map((a: VendorApplication) => a.id).sort()).toEqual(["new", "old"]);
		expect(res.body.pending).toBe(2);
		const declined = await s.admin(
			"admin/vendor-applications?status=declined",
			undefined,
			EDITOR_USER,
			"GET",
		);
		expect(declined.body.items.map((a: VendorApplication) => a.id)).toEqual(["no"]);
	});
});
