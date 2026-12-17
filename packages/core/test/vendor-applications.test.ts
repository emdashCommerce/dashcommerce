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
import { vendorApplyRoutes } from "../src/routes/vendor-apply";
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
		const mail = composeApplicationReceived({ siteName: "Shop" });
		expect(mail.subject).toBe("We got your application to sell on Shop");
		expect(mail.text).toContain("Thanks for applying to sell on Shop");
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
		// The address is not yet verified: none of the applicant's own words go in it.
		expect(mail.html).not.toContain("Crafts");
		expect(mail.text).not.toContain("Crafts");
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

	it("finds a vendor added by hand whatever the case of their email", async () => {
		const s = withApplications([application("a1")]);
		s.getCol("vendors").set("v9", {
			id: "v9",
			name: "Hand-made",
			email: " A1@Example.com",
		} as Vendor);
		const res = await s.admin("admin/vendor-applications/approve", { id: "a1" });
		expect(res.status).toBe(409);
		expect(vendorsOf(s)).toHaveLength(1);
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

const FORM = {
	shopName: "Ada Crafts",
	email: "ada@example.com",
	payoutCountry: "KE",
	sells: "Hand-thrown pottery and mugs",
	website: "https://instagram.com/adacrafts",
};

/** The storefront form, as the browser sends it. */
function apply(
	s: ReturnType<typeof store>,
	input: Record<string, unknown> = FORM,
	headers: Record<string, string> = {},
) {
	return s.call(vendorApplyRoutes as never, "vendor/apply", { input, headers });
}

const applicationsOf = (s: ReturnType<typeof store>) =>
	[...s.getCol("vendor_applications").values()] as VendorApplication[];
const RECEIVED = { status: "received" };
const PAYS_KE_NG = { payoutCountries: async () => ["KE", "NG"] };

describe("applying to sell", () => {
	it("tells the form whether applications are open, and where the store pays", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		const res = await s.call(vendorApplyRoutes as never, "vendor/apply", { method: "GET" });
		expect(res.body).toEqual({ mode: "approve", payoutCountries: ["KE", "NG"] });
	});

	it("saves a pending application and tells the applicant it arrived", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		const res = await apply(s, { ...FORM, email: " Ada@Example.com " });
		expect(res).toEqual({ status: 202, body: RECEIVED });
		expect(applicationsOf(s)).toEqual([
			expect.objectContaining({
				shopName: "Ada Crafts",
				email: "ada@example.com",
				payoutCountry: "KE",
				status: "pending",
			}),
		]);
		expect(s.mail.map((m) => [m.to, m.subject])).toEqual([
			["ada@example.com", `We got your application to sell on ${s.ctx.site.name}`],
		]);
		expect(vendorsOf(s)).toHaveLength(0);
	});

	it("makes the applicant a vendor at once when anyone can sign up", async () => {
		const s = store({ ...MOCK, "settings:vendorApplications": "open" }, PAYS_KE_NG);
		expect(await apply(s)).toEqual({ status: 202, body: RECEIVED });
		const [v] = vendorsOf(s);
		expect(applicationsOf(s)[0]).toMatchObject({ status: "approved", vendorId: v?.id });
		expect(s.mail.map((m) => m.subject)).toEqual([`You can start selling on ${s.ctx.site.name}`]);
	});

	it("leaves the application for the operator when the store cannot send email", async () => {
		const s = store({ ...MOCK, "settings:vendorApplications": "open" }, PAYS_KE_NG);
		Object.assign(s.ctx, { email: undefined });
		expect(await apply(s)).toEqual({ status: 202, body: RECEIVED });
		expect(applicationsOf(s)[0]?.status).toBe("pending");
		expect(vendorsOf(s)).toHaveLength(0);
	});

	it("is refused when applications are closed or the store is not a marketplace", async () => {
		for (const kv of [
			{ ...MOCK, "settings:vendorApplications": "closed" },
			{ "settings:stripeSecretKey": "sk_test_x" },
		]) {
			resetPaymentProviders();
			const s = store(kv);
			const res = await apply(s);
			expect(res).toEqual({
				status: 403,
				body: { error: "This marketplace isn't taking applications right now." },
			});
			expect(applicationsOf(s)).toHaveLength(0);
		}
	});

	it("quietly drops a form a bot filled in", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		expect(await apply(s, { ...FORM, company: "Acme" })).toEqual({ status: 202, body: RECEIVED });
		expect(applicationsOf(s)).toHaveLength(0);
		expect(s.mail).toHaveLength(0);
	});

	it("names the field that is wrong", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		for (const [field, value] of [
			["shopName", "A"],
			["email", "not-an-email"],
			["sells", "Pots, mug"],
			["website", "javascript:alert(1)"],
			["website", `https://example.com/${"a".repeat(281)}`],
			["website", ""],
			["payoutCountry", "ZZ"],
		] as const) {
			const res = await apply(s, { ...FORM, [field]: value });
			expect({ field, value, status: res.status, at: res.body.field }).toEqual({
				field,
				value,
				status: 400,
				at: field,
			});
			expect(typeof res.body.error).toBe("string");
		}
		expect(applicationsOf(s)).toHaveLength(0);
	});

	it("saves without a country when the provider cannot be asked", async () => {
		const s = store(MOCK, {
			payoutCountries: async () => {
				throw new Error("401 for key sk_live_secret");
			},
		});
		expect(await apply(s)).toEqual({ status: 202, body: RECEIVED });
		expect(applicationsOf(s)[0]?.payoutCountry).toBeUndefined();
	});

	it("answers an email it already knows exactly as a new one, and does nothing", async () => {
		const s = store(MOCK, {
			...PAYS_KE_NG,
			vendors: [{ id: "v1", name: "V1", email: "v1@example.com" } as Vendor],
		});
		s.getCol("vendor_applications").set("p", application("p", { email: "pending@example.com" }));
		s.getCol("vendor_applications").set(
			"d",
			application("d", { email: "declined@example.com", status: "declined" }),
		);
		for (const email of [" V1@Example.com ", "pending@example.com", "declined@example.com"]) {
			expect(await apply(s, { ...FORM, email })).toEqual({ status: 202, body: RECEIVED });
		}
		expect(applicationsOf(s)).toHaveLength(2);
		expect(s.mail).toHaveLength(0);
	});

	it("lets an email apply again once its application is deleted", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		await apply(s);
		const [first] = applicationsOf(s);
		await s.admin(
			`admin/vendor-applications/item?id=${first?.id}`,
			undefined,
			ADMIN_USER,
			"DELETE",
		);
		await apply(s);
		expect(applicationsOf(s)).toHaveLength(1);
		expect(applicationsOf(s)[0]?.id).not.toBe(first?.id);
	});
});

describe("limits on applying", () => {
	const from = (n: number, ip = "9.9.9.9") => ({ "x-forwarded-for": `1.2.3.${n}, ${ip}` });
	const as = (n: number) => ({ ...FORM, email: `seller${n}@example.com` });

	it("takes five an hour from one address, whatever the client puts first", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		setSystemTime(new Date("2026-12-17T10:00:00Z"));
		for (let n = 0; n < 5; n++) expect((await apply(s, as(n), from(n))).status).toBe(202);
		const sixth = await apply(s, as(5), from(5));
		expect(sixth.status).toBe(429);
		expect(applicationsOf(s)).toHaveLength(5);
		expect((await apply(s, as(6), from(6, "8.8.8.8"))).status).toBe(202);
		setSystemTime(new Date("2026-12-17T11:00:01Z"));
		expect((await apply(s, as(7), from(7))).status).toBe(202);
	});

	it("puts requests with no address in one shared allowance", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		for (let n = 0; n < 5; n++) expect((await apply(s, as(n))).status).toBe(202);
		expect((await apply(s, as(5))).status).toBe(429);
	});

	it("takes a hundred a day across the store", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		setSystemTime(new Date("2026-12-17T10:00:00Z"));
		for (let n = 0; n < 100; n++) {
			expect((await apply(s, as(n), from(n, `10.0.${n}.1`))).status).toBe(202);
		}
		const over = await apply(s, as(100), from(100, "10.1.0.1"));
		expect(over.status).toBe(429);
		expect(over.body.error).toBe(
			"We're getting a lot of applications today. Please try again tomorrow.",
		);
		setSystemTime(new Date("2026-12-18T00:00:01Z"));
		expect((await apply(s, as(101), from(101, "10.1.0.1"))).status).toBe(202);
	});

	it("holds to five from one address when the requests arrive together", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		const answers = await Promise.all(
			Array.from({ length: 20 }, (_, n) => apply(s, as(n), from(n))),
		);
		expect(answers.filter((a) => a.status === 202)).toHaveLength(5);
		expect(answers.filter((a) => a.status === 429)).toHaveLength(15);
		expect(applicationsOf(s)).toHaveLength(5);
	});

	it("never takes a day place for a request over its address limit", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		setSystemTime(new Date("2026-12-17T10:00:00Z"));
		const day = "state:vendorApply:day:2026-12-17";
		// Contention: every attempt to lower the day count loses.
		const cas = s.ctx.kv.compareAndSet.bind(s.ctx.kv);
		s.ctx.kv.compareAndSet = async (key: string, expected: string | null, value: unknown) => {
			const current = (await s.ctx.kv.get<number>(key)) ?? 0;
			if (key === day && typeof value === "number" && value < current) return { applied: false };
			return cas(key, expected, value);
		};
		for (let n = 0; n < 5; n++) expect((await apply(s, as(n), from(n))).status).toBe(202);
		for (let n = 5; n < 10; n++) expect((await apply(s, as(n), from(n))).status).toBe(429);
		expect(await s.ctx.kv.get<number>(day)).toBe(5);
	});

	it("asks the provider where it pays at most once an hour", async () => {
		let asked = 0;
		const s = store(MOCK, {
			payoutCountries: async () => {
				asked++;
				return ["KE", "NG"];
			},
		});
		setSystemTime(new Date("2026-12-17T10:00:00Z"));
		for (let n = 0; n < 3; n++)
			await s.call(vendorApplyRoutes as never, "vendor/apply", { method: "GET" });
		await apply(s, as(1), from(1));
		expect(asked).toBe(1);
		setSystemTime(new Date("2026-12-17T11:00:01Z"));
		await s.call(vendorApplyRoutes as never, "vendor/apply", { method: "GET" });
		expect(asked).toBe(2);
	});

	it("counts only applications it saved", async () => {
		const s = store(MOCK, PAYS_KE_NG);
		for (let n = 0; n < 6; n++) await apply(s, { ...as(n), sells: "x" }, from(n));
		for (let n = 0; n < 6; n++) await apply(s, FORM, from(n));
		expect((await apply(s, as(99), from(99))).status).toBe(202);
	});
});
