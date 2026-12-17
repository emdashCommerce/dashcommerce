/**
 * Applications to sell on the marketplace: what the storefront form saves,
 * and the operator's approval that turns one into a vendor.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { VENDOR_APPLICATION_MODES, type VendorApplicationMode } from "../settings/schema";
import type { Vendor, VendorApplication } from "../types";
import { createVendorRecord, findVendorByEmail } from "./onboarding";
import { activeProvider, checkPayoutCountry } from "./payout-country";
import { isMarketplace } from "./readiness";
import { sendSettingsLink } from "./settings-token";

/** How sellers join right now. Closed on a store that is not a marketplace. */
export async function vendorApplicationMode(ctx: PluginContext): Promise<VendorApplicationMode> {
	if (!(await isMarketplace(ctx))) return "closed";
	const mode = await ctx.kv.get<string>("settings:vendorApplications");
	return VENDOR_APPLICATION_MODES.includes(mode as VendorApplicationMode)
		? (mode as VendorApplicationMode)
		: "approve";
}

type ApplicationsStore = StorageCollection<VendorApplication> & {
	getVersioned?(id: string): Promise<{ value: VendorApplication; revision: string } | null>;
	compareAndSet?(
		id: string,
		revision: string,
		value: VendorApplication,
	): Promise<{ applied: boolean }>;
};

export function applicationsStore(ctx: PluginContext): ApplicationsStore {
	return (ctx.storage as unknown as { vendor_applications: ApplicationsStore }).vendor_applications;
}

export async function getApplication(
	ctx: PluginContext,
	id: string,
): Promise<VendorApplication | null> {
	const raw = await applicationsStore(ctx).get(id);
	return raw ? { ...raw, id } : null;
}

type Decision = { ok: false; status: 404 | 409; error: string };

const NOT_FOUND: Decision = { ok: false, status: 404, error: "Application not found" };
const DECIDED: Decision = {
	ok: false,
	status: 409,
	error: "This application has already been decided",
};

/**
 * Move a pending application on. Where the host can compare-and-set, two
 * decisions racing on one application leave exactly one winner.
 */
async function decide(
	ctx: PluginContext,
	id: string,
	change: (current: VendorApplication) => VendorApplication,
): Promise<{ ok: true; application: VendorApplication } | Decision> {
	const store = applicationsStore(ctx);
	if (!store.getVersioned || !store.compareAndSet) {
		const current = await getApplication(ctx, id);
		if (!current) return NOT_FOUND;
		if (current.status !== "pending") return DECIDED;
		const next = change(current);
		await store.put(id, next);
		return { ok: true, application: next };
	}
	const snapshot = await store.getVersioned(id);
	if (!snapshot) return NOT_FOUND;
	if (snapshot.value.status !== "pending") return DECIDED;
	const next = change({ ...snapshot.value, id });
	const { applied } = await store.compareAndSet(id, snapshot.revision, next);
	return applied ? { ok: true, application: next } : DECIDED;
}

async function patchApplication(
	ctx: PluginContext,
	application: VendorApplication,
	patch: Partial<VendorApplication>,
): Promise<VendorApplication> {
	const next = { ...application, ...patch, updatedAt: new Date().toISOString() };
	await applicationsStore(ctx).put(application.id, next);
	return next;
}

/**
 * Turn a pending application into a vendor and email them their settings
 * link. The vendor starts with no payout account, so is not ready to sell.
 */
export async function approveApplication(
	ctx: PluginContext,
	id: string,
): Promise<
	{ ok: true; vendor: Vendor; url: string; expiresAt: number; emailed: boolean } | Decision
> {
	const pending = await getApplication(ctx, id);
	if (!pending) return NOT_FOUND;
	if (pending.status !== "pending") return DECIDED;
	if (await findVendorByEmail(ctx, pending.email)) {
		return { ok: false, status: 409, error: "A vendor with this email already exists" };
	}
	// Claimed before the vendor is created, so a second approval creates none.
	const claimed = await decide(ctx, id, (current) => ({
		...current,
		status: "approved",
		updatedAt: new Date().toISOString(),
	}));
	if (!claimed.ok) return claimed;
	const application = claimed.application;

	let payoutCountry: string | undefined;
	if (application.payoutCountry) {
		const { provider, credentials } = await activeProvider(ctx);
		const check = await checkPayoutCountry(
			ctx,
			provider,
			credentials,
			null,
			application.payoutCountry,
		);
		if (check.ok) payoutCountry = check.country;
	}
	const vendor = await createVendorRecord(ctx, {
		name: application.shopName,
		email: application.email,
		payoutCountry,
	});
	const sent = await sendSettingsLink(ctx, vendor.id, "approved");
	if (!sent) throw new Error(`Vendor ${vendor.id} vanished while being approved`);
	await patchApplication(ctx, application, { vendorId: vendor.id, linkEmailed: sent.emailed });
	return {
		ok: true,
		vendor: sent.vendor,
		url: sent.url,
		expiresAt: sent.expiresAt,
		emailed: sent.emailed,
	};
}

/** Decline a pending application. Nobody is emailed. */
export async function declineApplication(
	ctx: PluginContext,
	id: string,
): Promise<{ ok: true } | Decision> {
	const result = await decide(ctx, id, (current) => ({
		...current,
		status: "declined",
		updatedAt: new Date().toISOString(),
	}));
	return result.ok ? { ok: true } : result;
}
