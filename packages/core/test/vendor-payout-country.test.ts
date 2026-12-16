import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { adminApiRoutes } from "../src/routes/admin-api";
import type { Vendor } from "../src/types";
import { upsertVendorFromStripeAccount } from "../src/vendors/onboarding";
import { ADMIN_USER, makeRouteContext } from "./helpers/route-harness";

beforeEach(() => resetPaymentProviders());
afterEach(() => resetPaymentProviders());

/** A split provider that pays vendors in `countries`, or anywhere when it lists none. */
function provider(countries?: string[]) {
	return {
		...createMockPaymentProvider({ id: "flw" }),
		label: "Flutterwave",
		capabilities: { splits: true },
		...(countries ? { listPayoutCountries: async () => countries } : {}),
		async createPayoutAccount(_ctx: unknown, input: { country: string }) {
			return { accountReference: "RS_TEST", country: input.country };
		},
	};
}

function vendor(overrides: Partial<Vendor> = {}): Vendor {
	return {
		id: "v1",
		name: "Vendor One",
		email: "v1@example.com",
		onboardingStatus: "pending",
		platformFeePercent: 0,
		detailsSubmitted: false,
		chargesEnabled: false,
		payoutsEnabled: false,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

async function post(ctx: PluginContext, route: string, input: Record<string, unknown>) {
	const routeCtx = {
		request: new Request(`http://test/${route}`, { method: "POST" }),
		input,
		user: ADMIN_USER,
	} as unknown as RouteContext;
	const res = (await adminApiRoutes[route].handler(routeCtx, ctx)) as Response;
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const payoutAccount = (country: string, extra: Record<string, unknown> = {}) => ({
	providerId: "flw",
	vendorId: "v1",
	accountNumber: "0690000031",
	bankCode: "044",
	country,
	businessName: "Vendor One",
	businessEmail: "v1@example.com",
	businessMobile: "09087930450",
	...extra,
});

describe("a vendor's payout country comes from the provider", () => {
	it("refuses a payout account in a country the provider cannot pay", async () => {
		registerPaymentProvider(provider(["NG", "GH"]));
		const { ctx, getCol } = makeRouteContext({ "settings:flwSecretKey": "test-key" });
		getCol("vendors").set("v1", vendor());

		const res = await post(ctx, "admin/vendors/payout-account", payoutAccount("KE"));

		expect(res.status).toBe(400);
		expect(String(res.body.error)).toContain("NG, GH");
		expect(getCol("vendors").get("v1")).toEqual(vendor());
	});

	it("records the country when the provider can pay there", async () => {
		registerPaymentProvider(provider(["NG", "GH"]));
		const { ctx, getCol } = makeRouteContext({ "settings:flwSecretKey": "test-key" });
		getCol("vendors").set("v1", vendor());

		const res = await post(ctx, "admin/vendors/payout-account", payoutAccount("ng"));

		expect(res.status).toBe(201);
		expect((res.body.vendor as Vendor).payoutCountry).toBe("NG");
	});

	it("keeps a vendor with an account in the country they chose", async () => {
		registerPaymentProvider(provider(["NG", "GH"]));
		const { ctx, getCol } = makeRouteContext({ "settings:flwSecretKey": "test-key" });
		const existing = vendor({
			payoutCountry: "NG",
			paymentAccounts: {
				flw: { accountReference: "RS_OLD", status: "active", updatedAt: "2026-01-01T00:00:00Z" },
			},
		});
		getCol("vendors").set("v1", existing);

		const res = await post(
			ctx,
			"admin/vendors/payout-account",
			payoutAccount("GH", { replace: true }),
		);

		expect(res.status).toBe(409);
		expect(getCol("vendors").get("v1")).toEqual(existing);
	});

	it("accepts any country from a provider that lists none", async () => {
		registerPaymentProvider(provider());
		const { ctx, getCol } = makeRouteContext({ "settings:flwSecretKey": "test-key" });
		getCol("vendors").set("v1", vendor());

		const res = await post(ctx, "admin/vendors/payout-account", payoutAccount("KE"));

		expect(res.status).toBe(201);
		expect((res.body.vendor as Vendor).payoutCountry).toBe("KE");
	});

	it("needs a payout country to add a vendor with an existing provider account", async () => {
		registerPaymentProvider(provider(["NG"]));
		const { ctx } = makeRouteContext({ "settings:flwSecretKey": "test-key" });
		const manual = (payoutCountry?: string) =>
			post(ctx, "admin/vendors/item", {
				name: "Vendor Two",
				email: "v2@example.com",
				paymentAccount: { providerId: "flw", accountReference: "RS_EXISTING", status: "active" },
				...(payoutCountry ? { payoutCountry } : {}),
			});

		expect((await manual()).status).toBe(400);
		expect((await manual("KE")).status).toBe(400);
		const added = await manual("NG");
		expect(added.status).toBe(201);
		expect((added.body.vendor as Vendor).payoutCountry).toBe("NG");
	});
});

describe("editing a vendor", () => {
	const flw = (accountReference: string) => ({
		paymentAccounts: [{ providerId: "flw", accountReference, status: "active" }],
	});
	async function patch(ctx: PluginContext, input: Record<string, unknown>) {
		const routeCtx = {
			request: new Request("http://test/admin/vendors/item?id=v1", { method: "PATCH" }),
			input,
			user: ADMIN_USER,
		} as unknown as RouteContext;
		const res = (await adminApiRoutes["admin/vendors/item"].handler(routeCtx, ctx)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	it("asks for the payout country before a first account is typed in", async () => {
		registerPaymentProvider(provider(["NG"]));
		const { ctx, getCol } = makeRouteContext({ "settings:flwSecretKey": "test-key" });
		getCol("vendors").set("v1", vendor());

		expect((await patch(ctx, flw("RS_NEW"))).status).toBe(400);
		expect((await patch(ctx, { ...flw("RS_NEW"), payoutCountry: "KE" })).status).toBe(400);
		const saved = await patch(ctx, { ...flw("RS_NEW"), payoutCountry: "NG" });
		expect(saved.status).toBe(200);
		expect((saved.body.vendor as Vendor).payoutCountry).toBe("NG");
	});

	it("still saves a vendor from before payout countries, account untouched", async () => {
		registerPaymentProvider(provider(["NG"]));
		const { ctx, getCol } = makeRouteContext({ "settings:flwSecretKey": "test-key" });
		getCol("vendors").set(
			"v1",
			vendor({
				paymentAccounts: {
					flw: { accountReference: "RS_OLD", status: "active", updatedAt: "2026-01-01T00:00:00Z" },
				},
			}),
		);

		const saved = await patch(ctx, { name: "Renamed", ...flw("RS_OLD") });

		expect(saved.status).toBe(200);
		expect((saved.body.vendor as Vendor).name).toBe("Renamed");
	});
});

describe("Stripe Connect onboarding", () => {
	function stripeStore() {
		const created: Array<Record<string, string>> = [];
		const harness = makeRouteContext(
			{ "settings:stripeSecretKey": "sk_test_x", "settings:connectEnabled": true },
			async (url, init) => {
				if (url.includes("/country_specs")) {
					return Response.json({ data: [{ id: "GB" }, { id: "DE" }], has_more: false });
				}
				if (url.includes("/account_links")) {
					return Response.json({ url: "https://connect.stripe.com/setup/x", expires_at: 1 });
				}
				created.push(Object.fromEntries(new URLSearchParams(String(init?.body))));
				return Response.json({ id: "acct_new" });
			},
		);
		return { ...harness, created };
	}
	const link = (country?: string) => ({
		email: "v3@example.com",
		name: "Vendor Three",
		refreshUrl: "https://shop.example/admin",
		returnUrl: "https://shop.example/admin",
		...(country ? { country } : {}),
	});

	it("creates no Stripe account until a country Stripe supports is chosen", async () => {
		const { ctx, created } = stripeStore();

		expect((await post(ctx, "admin/vendors/onboard-link", link())).status).toBe(400);
		expect((await post(ctx, "admin/vendors/onboard-link", link("NG"))).status).toBe(400);
		expect(created).toEqual([]);
	});

	it("creates the account in the chosen country and records it on the vendor", async () => {
		const { ctx, created } = stripeStore();

		const res = await post(ctx, "admin/vendors/onboard-link", link("gb"));

		expect(res.status).toBe(200);
		expect(created).toHaveLength(1);
		expect(created[0]?.country).toBe("GB");
		expect((res.body.vendor as Vendor).payoutCountry).toBe("GB");
	});

	it("fills in the country of a vendor onboarded before it was recorded", async () => {
		const { ctx, getCol } = makeRouteContext({});
		getCol("vendors").set("v1", vendor({ stripeAccountId: "acct_old" }));

		const updated = await upsertVendorFromStripeAccount(ctx, {
			id: "acct_old",
			country: "fr",
			charges_enabled: true,
		});

		expect(updated?.payoutCountry).toBe("FR");
	});

	it("takes a Stripe vendor's country from Stripe, never from the form", async () => {
		const { ctx, getCol } = makeRouteContext({ "settings:connectEnabled": true });
		getCol("vendors").set("v1", vendor({ stripeAccountId: "acct_old" }));

		const routeCtx = {
			request: new Request("http://test/admin/vendors/item?id=v1", { method: "PATCH" }),
			input: { payoutCountry: "NG" },
			user: ADMIN_USER,
		} as unknown as RouteContext;
		const res = (await adminApiRoutes["admin/vendors/item"].handler(routeCtx, ctx)) as Response;

		expect(res.status).toBe(400);
		expect((getCol("vendors").get("v1") as Vendor).payoutCountry).toBeUndefined();
	});
});
