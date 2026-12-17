/**
 * A vendor's own settings, reached through the link the operator sends them.
 *
 *   GET  vendor/settings                  → what the settings page shows
 *   POST vendor/settings/shipping-rules   body: { shippingRules }
 *   POST vendor/settings/coupons          body: a new coupon's fields
 *   POST vendor/settings/coupon-status    body: { id, status: "active" | "inactive" }
 *   POST vendor/settings/payout-country   body: { payoutCountry }
 *   POST vendor/settings/onboarding-link  body: {}  (Stripe Connect only)
 *
 * There is no vendor login. The routes are public and every one of them
 * takes the vendor from the signed token in the `X-Vendor-Token` header and
 * from nothing else: a vendor id in the body or the query is never read. The
 * header keeps the token out of URLs, so out of access logs and referrers.
 *
 * Every refusal of a token is the same 401, whatever was wrong with it, and
 * is decided before anything but the one vendor is read from storage.
 */

import type { PluginContext, RouteContext, StorageCollection } from "emdash";
import {
	DEFAULT_PAYMENT_PROVIDER_ID,
	getPaymentProvider,
	loadPaymentProviderCredentials,
} from "../payment-provider";
import type { Coupon, Vendor } from "../types";
import { getPublicSiteUrl } from "../util/site-url";
import { isUniqueViolation } from "../util/storage";
import { startOnboarding, updateVendor } from "../vendors/onboarding";
import { checkPayoutCountry, hasPayoutAccount } from "../vendors/payout-country";
import { isMarketplace, vendorSellBlock } from "../vendors/readiness";
import { sameSettingsLink, verifyVendorSettingsToken } from "../vendors/settings-token";
import { parseShippingRules, storeCurrencies } from "../vendors/shipping";
import { connectEnabled } from "../vendors/split";
import { couponInputError, upsertCoupon } from "./admin-api";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function couponsStore(ctx: PluginContext): StorageCollection<Coupon> {
	return (ctx.storage as unknown as { coupons: StorageCollection<Coupon> }).coupons;
}

/** One answer for every token that is not this vendor's current link. */
function linkRefused(): Response {
	return json(
		{ error: "This settings link is not valid or has expired. Ask the store for a new one." },
		401,
	);
}

type Handler = (
	ctx: PluginContext,
	vendor: Vendor,
	input: Record<string, unknown>,
) => Promise<Response>;

/** A public route that runs `handler` only for the vendor the token names. */
function vendorRoute(method: "GET" | "POST", handler: Handler) {
	return {
		public: true,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = (_c ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const vendor = await verifyVendorSettingsToken(
				ctx,
				routeCtx.request.headers.get("X-Vendor-Token"),
			);
			// Vendors act for themselves only on a marketplace. Elsewhere the
			// platform sells their products, and a link issued earlier is dead.
			if (!vendor || !(await isMarketplace(ctx))) return linkRefused();
			if (routeCtx.request.method !== method) return json({ error: "Method not allowed" }, 405);
			if (method === "GET") return handler(ctx, vendor, {});
			const { input } = routeCtx;
			if (typeof input !== "object" || input === null || Array.isArray(input)) {
				return json({ error: "Send a JSON object." }, 400);
			}
			return handler(ctx, vendor, input as Record<string, unknown>);
		},
	};
}

/**
 * Save `patch` on the token's vendor. Null when the vendor was suspended,
 * sent a new link or stopped passing `allowed` since the token was checked.
 */
function save(
	ctx: PluginContext,
	vendor: Vendor,
	patch: Partial<Vendor>,
	allowed: (current: Vendor) => boolean = () => true,
): Promise<Vendor | null> {
	return updateVendor(ctx, vendor.id, (current) =>
		sameSettingsLink(current, vendor) && allowed(current)
			? { ...current, ...patch, updatedAt: new Date().toISOString() }
			: null,
	);
}

async function activeProvider(ctx: PluginContext) {
	const id = (await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
	return {
		id,
		provider: getPaymentProvider(id) ?? null,
		credentials: await loadPaymentProviderCredentials(ctx.kv, id),
	};
}

// shortcut: reads every coupon to find one vendor's, because `coupons` has no
// vendorId index. Add the index when stores hold thousands of coupons.
async function couponsOf(ctx: PluginContext, vendorId: string): Promise<Coupon[]> {
	const own: Coupon[] = [];
	let cursor: string | undefined;
	do {
		const page = await couponsStore(ctx).query({
			orderBy: { createdAt: "desc" },
			limit: 100,
			...(cursor ? { cursor } : {}),
		});
		for (const row of page.items) {
			if (row.data.vendorId === vendorId) own.push({ ...row.data, id: row.id });
		}
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
	return own;
}

const getSettings: Handler = async (ctx, vendor) => {
	const { id, provider, credentials } = await activeProvider(ctx);
	// Null: the provider cannot say where it pays. Empty: it could not be asked.
	let payoutCountries: readonly string[] | null = null;
	if (provider?.listPayoutCountries && credentials) {
		try {
			payoutCountries = await provider.listPayoutCountries(ctx, credentials);
		} catch {
			payoutCountries = [];
		}
	}
	// Named field by field: the vendor record also holds account references.
	return json({
		name: vendor.name,
		payoutCountry: vendor.payoutCountry ?? null,
		hasPayoutAccount:
			id === "stripe" ? Boolean(vendor.stripeAccountId) : Boolean(vendor.paymentAccounts?.[id]),
		sellBlock: await vendorSellBlock(ctx, vendor),
		shippingRules: vendor.shippingRules ?? [],
		coupons: await couponsOf(ctx, vendor.id),
		currencies: await storeCurrencies(ctx),
		payoutCountries,
	});
};

const postShippingRules: Handler = async (ctx, vendor, input) => {
	const parsed = parseShippingRules(input.shippingRules, await storeCurrencies(ctx));
	if ("error" in parsed) return json({ error: parsed.error }, 400);
	const saved = await save(ctx, vendor, { shippingRules: parsed.rules });
	return saved ? json({ shippingRules: parsed.rules }) : linkRefused();
};

const postCoupon: Handler = async (ctx, vendor, input) => {
	const problem = couponInputError(input);
	if (problem) return json({ error: problem }, 400);
	try {
		const coupon = await upsertCoupon(ctx, {
			...(input as Partial<Coupon>),
			code: (input.code as string).trim(),
			vendorId: vendor.id,
		});
		return json({ coupon }, 201);
	} catch (err) {
		if (!isUniqueViolation(err)) throw err;
		return json({ error: "That coupon code is already taken. Choose another." }, 409);
	}
};

const postCouponStatus: Handler = async (ctx, vendor, input) => {
	const { id, status } = input;
	if (typeof id !== "string" || !id || (status !== "active" && status !== "inactive")) {
		return json({ error: "Send the coupon's id and a status of active or inactive." }, 400);
	}
	const coupon = await couponsStore(ctx).get(id);
	// Another seller's coupon is answered as one that does not exist.
	if (!coupon || coupon.vendorId !== vendor.id) return json({ error: "Coupon not found" }, 404);
	const next: Coupon = { ...coupon, id, status, updatedAt: new Date().toISOString() };
	await couponsStore(ctx).put(id, next);
	return json({ coupon: next });
};

/** A 502 carries the provider's own error text, which is the store's to read, not the vendor's. */
function payoutRefused(payout: { status: number; error: string }): Response {
	const error =
		payout.status === 502
			? "Could not check where the store can pay you. Try again later."
			: payout.error;
	return json({ error }, payout.status);
}

const postPayoutCountry: Handler = async (ctx, vendor, input) => {
	// With an account the country is the account's: Stripe's to say, or fixed
	// when the store created it.
	if (hasPayoutAccount(vendor)) {
		return json(
			{ error: "Your payout account is already set up, so its country cannot be changed here." },
			409,
		);
	}
	if (typeof input.payoutCountry !== "string") {
		return json({ error: "Choose your payout country (a two-letter country code)." }, 400);
	}
	const { provider, credentials } = await activeProvider(ctx);
	const payout = await checkPayoutCountry(ctx, provider, credentials, vendor, input.payoutCountry);
	if (!payout.ok) return payoutRefused(payout);
	const saved = await save(
		ctx,
		vendor,
		{ payoutCountry: payout.country },
		(current) => !hasPayoutAccount(current),
	);
	return saved ? json({ payoutCountry: payout.country }) : linkRefused();
};

const postOnboardingLink: Handler = async (ctx, vendor) => {
	const { id, provider, credentials } = await activeProvider(ctx);
	if (id !== "stripe" || !credentials || !(await connectEnabled(ctx))) {
		return json(
			{ error: "The store sets up your payout account. Ask the store to add it for you." },
			409,
		);
	}
	// A vendor whose account already exists only needs a fresh link: the
	// account has its country, whether or not it was ever recorded here.
	if (!vendor.stripeAccountId) {
		if (!vendor.payoutCountry) return json({ error: "Choose your payout country first." }, 400);
		// The account is about to be created, in one country for good.
		const payout = await checkPayoutCountry(ctx, provider, credentials, vendor, undefined);
		if (!payout.ok) return payoutRefused(payout);
	}
	// Built here, never taken from the request: Stripe sends the vendor to them.
	const settingsPage = `${getPublicSiteUrl(ctx)}/vendor/settings`;
	try {
		const { url, expiresAt } = await startOnboarding(ctx, {
			vendorId: vendor.id,
			email: vendor.email,
			name: vendor.name,
			...(vendor.payoutCountry ? { country: vendor.payoutCountry } : {}),
			refreshUrl: settingsPage,
			returnUrl: settingsPage,
			client: { secretKey: credentials.secretKey },
		});
		return json({ url, expiresAt });
	} catch (err) {
		ctx.log.warn("Vendor onboarding link failed", {
			vendorId: vendor.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return json({ error: "Could not start payout onboarding. Try again later." }, 502);
	}
};

export const vendorSettingsRoutes = {
	"vendor/settings": vendorRoute("GET", getSettings),
	"vendor/settings/shipping-rules": vendorRoute("POST", postShippingRules),
	"vendor/settings/coupons": vendorRoute("POST", postCoupon),
	"vendor/settings/coupon-status": vendorRoute("POST", postCouponStatus),
	"vendor/settings/payout-country": vendorRoute("POST", postPayoutCountry),
	"vendor/settings/onboarding-link": vendorRoute("POST", postOnboardingLink),
};
