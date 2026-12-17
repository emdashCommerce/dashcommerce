/**
 * Vendor onboarding orchestration.
 *
 * The merchant creates a vendor record in the admin UI; the vendor then
 * clicks a link that lands us at `startOnboarding`, which:
 *   1. Looks up (or creates) the Stripe Account for this vendor email.
 *   2. Generates an AccountLink with refresh/return URLs pointing back at
 *      the storefront onboarding page.
 *   3. Persists stripeAccountId + initial vendor row if not present.
 *
 * The returned `url` is a one-time, short-TTL Stripe-hosted URL the vendor
 * follows to complete KYC. Onboarding state updates arrive via the
 * `account.updated` webhook.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { sendVendorInvite } from "../emails";
import type { StripeClientOptions } from "../stripe/client";
import {
	type StripeAccount,
	createAccount,
	createAccountLink,
	retrieveAccount,
} from "../stripe/connect";
import type { Vendor, VendorPaymentAccount } from "../types";
import { randomId } from "../util/ids";

type VendorStore = StorageCollection<Vendor>;
function vendorsStore(ctx: PluginContext): VendorStore {
	return (ctx.storage as unknown as { vendors: VendorStore }).vendors;
}

export interface StartOnboardingInput {
	vendorId?: string;
	email: string;
	name: string;
	country?: string;
	refreshUrl: string;
	returnUrl: string;
	platformFeePercent?: number;
	client: StripeClientOptions;
}

export interface StartOnboardingResult {
	vendor: Vendor;
	url: string;
	expiresAt: string;
}

export async function findVendorByEmail(ctx: PluginContext, email: string): Promise<Vendor | null> {
	const res = await vendorsStore(ctx).query({ where: { email }, limit: 1 });
	const row = res.items[0];
	if (!row) return null;
	return { ...(row.data as Vendor), id: row.id };
}

/**
 * The vendor with `email`, ignoring case and spaces. Vendors saved before
 * emails were lowercased may differ in case, so a miss on the exact match
 * reads every vendor.
 */
// shortcut: a full read of vendors on a miss; for approvals only, which are rare. Index a lowercased email if vendors run to thousands.
export async function findVendorByEmailAnyCase(
	ctx: PluginContext,
	email: string,
): Promise<Vendor | null> {
	const wanted = email.trim().toLowerCase();
	const exact = await findVendorByEmail(ctx, wanted);
	if (exact) return exact;
	let cursor: string | undefined;
	do {
		const page = await vendorsStore(ctx).query({ limit: 100, ...(cursor ? { cursor } : {}) });
		const row = page.items.find(
			(r) => (r.data as Vendor).email?.trim().toLowerCase() === wanted,
		);
		if (row) return { ...(row.data as Vendor), id: row.id };
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
	return null;
}

export async function findVendorByStripeAccountId(
	ctx: PluginContext,
	stripeAccountId: string,
): Promise<Vendor | null> {
	const res = await vendorsStore(ctx).query({
		where: { stripeAccountId },
		limit: 1,
	});
	const row = res.items[0];
	if (!row) return null;
	return { ...(row.data as Vendor), id: row.id };
}

export async function getVendor(ctx: PluginContext, vendorId: string): Promise<Vendor | null> {
	const raw = await vendorsStore(ctx).get(vendorId);
	if (!raw) return null;
	return { ...(raw as Vendor), id: vendorId };
}

/**
 * Change a vendor's record. Where the host can compare-and-set, a write that
 * lands in between (a suspension, a new settings link) is kept and `change`
 * runs again on it. Returns the saved vendor, or null when the vendor is
 * gone or `change` returns null.
 */
export async function updateVendor(
	ctx: PluginContext,
	vendorId: string,
	change: (current: Vendor) => Vendor | null,
): Promise<Vendor | null> {
	const store = vendorsStore(ctx) as VendorStore & {
		getVersioned?(id: string): Promise<{ value: Vendor; revision: string } | null>;
		compareAndSet?(id: string, revision: string, value: Vendor): Promise<{ applied: boolean }>;
	};
	if (!store.getVersioned || !store.compareAndSet) {
		const current = await getVendor(ctx, vendorId);
		const next = current && change(current);
		if (next) await store.put(vendorId, next);
		return next;
	}
	for (let attempt = 0; attempt < 3; attempt++) {
		const snapshot = await store.getVersioned(vendorId);
		const next = snapshot && change({ ...snapshot.value, id: vendorId });
		if (!snapshot || !next) return null;
		if ((await store.compareAndSet(vendorId, snapshot.revision, next)).applied) return next;
	}
	throw new Error(`Vendor ${vendorId} changed during update`);
}

/** Save a new vendor with no Stripe account, as the Vendors page's "Add vendor" does. */
export async function createVendorRecord(
	ctx: PluginContext,
	input: {
		name: string;
		email: string;
		payoutCountry?: string;
		platformFeePercent?: number;
		paymentAccounts?: Record<string, VendorPaymentAccount>;
	},
): Promise<Vendor> {
	const accounts = input.paymentAccounts ?? {};
	const now = new Date().toISOString();
	const vendor: Vendor = {
		id: randomId(),
		name: input.name,
		email: input.email.trim().toLowerCase(),
		onboardingStatus: Object.values(accounts).some((a) => a.status === "active")
			? "active"
			: "pending",
		...(input.payoutCountry ? { payoutCountry: input.payoutCountry } : {}),
		platformFeePercent: input.platformFeePercent ?? 0,
		detailsSubmitted: false,
		chargesEnabled: false,
		payoutsEnabled: false,
		...(Object.keys(accounts).length > 0 ? { paymentAccounts: accounts } : {}),
		createdAt: now,
		updatedAt: now,
	};
	await vendorsStore(ctx).put(vendor.id, vendor);
	return vendor;
}

export async function startOnboarding(
	ctx: PluginContext,
	input: StartOnboardingInput,
): Promise<StartOnboardingResult> {
	let vendor: Vendor | null = input.vendorId
		? await getVendor(ctx, input.vendorId)
		: await findVendorByEmail(ctx, input.email.toLowerCase());

	let stripeAccount: StripeAccount;
	if (!vendor || !vendor.stripeAccountId) {
		stripeAccount = await createAccount(
			ctx,
			{
				email: input.email,
				country: input.country,
				type: "express",
				metadata: {
					dashcommerceVendorId: vendor?.id ?? "",
				},
			},
			input.client,
			`vendor-acct:${vendor?.id ?? input.email.toLowerCase()}`,
		);
	} else {
		stripeAccount = await retrieveAccount(ctx, vendor.stripeAccountId, input.client);
	}

	const now = new Date().toISOString();
	if (!vendor) {
		vendor = {
			id: randomId(),
			stripeAccountId: stripeAccount.id,
			name: input.name,
			email: input.email.toLowerCase(),
			onboardingStatus: "pending",
			...(input.country ? { payoutCountry: input.country } : {}),
			platformFeePercent: input.platformFeePercent ?? 0,
			detailsSubmitted: !!stripeAccount.details_submitted,
			chargesEnabled: !!stripeAccount.charges_enabled,
			payoutsEnabled: !!stripeAccount.payouts_enabled,
			createdAt: now,
			updatedAt: now,
		};
	} else {
		vendor = {
			// Stripe took a while to answer: build on the record as it is now,
			// so a suspension or a new settings link saved meanwhile is kept.
			...((await getVendor(ctx, vendor.id)) ?? vendor),
			...(input.country && !vendor.stripeAccountId ? { payoutCountry: input.country } : {}),
			stripeAccountId: stripeAccount.id,
			detailsSubmitted: !!stripeAccount.details_submitted,
			chargesEnabled: !!stripeAccount.charges_enabled,
			payoutsEnabled: !!stripeAccount.payouts_enabled,
			updatedAt: now,
		};
	}
	await vendorsStore(ctx).put(vendor.id, vendor);

	const link = await createAccountLink(
		ctx,
		{
			account: stripeAccount.id,
			refreshUrl: input.refreshUrl,
			returnUrl: input.returnUrl,
		},
		input.client,
		`vendor-link:${vendor.id}:${Date.now()}`,
	);

	// Fire-and-forget invite email. `sendVendorInvite` swallows provider
	// errors; the onboarding URL is also returned from this function so
	// the caller can surface it in the admin UI as a backup channel.
	await sendVendorInvite(ctx, vendor, link.url);

	return {
		vendor,
		url: link.url,
		expiresAt: new Date(link.expires_at * 1000).toISOString(),
	};
}

export async function upsertVendorFromStripeAccount(
	ctx: PluginContext,
	account: StripeAccount,
): Promise<Vendor | null> {
	const existing = await findVendorByStripeAccountId(ctx, account.id);
	if (!existing) return null;
	const payoutCountry = account.country?.toUpperCase() ?? existing.payoutCountry;
	const updated: Vendor = {
		...existing,
		...(payoutCountry ? { payoutCountry } : {}),
		detailsSubmitted: !!account.details_submitted,
		chargesEnabled: !!account.charges_enabled,
		payoutsEnabled: !!account.payouts_enabled,
		onboardingStatus: account.charges_enabled
			? "active"
			: account.details_submitted
				? "restricted"
				: "pending",
		updatedAt: new Date().toISOString(),
	};
	await vendorsStore(ctx).put(existing.id, updated);
	return updated;
}
