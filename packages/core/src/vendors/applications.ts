/**
 * Applications to sell on the marketplace: what the storefront form saves,
 * and the operator's approval that turns one into a vendor.
 */

import type { PluginContext, StorageCollection } from "emdash";
import { getOrCreateSigningSecret, hmacHex } from "../downloads/tokens";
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

/** Field limits; the storefront form keeps a copy, checked equal by a test. */
export const APPLICATION_LIMITS = {
	shopName: { min: 2, max: 80 },
	sells: { min: 10, max: 1000 },
	website: { max: 300 },
} as const;

export type ApplicationFields = Omit<
	VendorApplication,
	"id" | "status" | "vendorId" | "linkEmailed" | "createdAt" | "updatedAt"
>;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The form's fields, or the first one that is wrong. The country is checked against the provider elsewhere. */
export function parseApplication(
	input: Record<string, unknown>,
): { ok: true; value: ApplicationFields } | { ok: false; field: string; error: string } {
	const shopName = text(input.shopName);
	const { shopName: nameLimit, sells: sellsLimit, website: siteLimit } = APPLICATION_LIMITS;
	if (shopName.length < nameLimit.min || shopName.length > nameLimit.max) {
		return {
			ok: false,
			field: "shopName",
			error: `Enter your shop's name (${nameLimit.min} to ${nameLimit.max} characters).`,
		};
	}
	const email = text(input.email).toLowerCase();
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
		return { ok: false, field: "email", error: "Enter a valid email address." };
	}
	const payoutCountry = text(input.payoutCountry).toUpperCase();
	if (!/^[A-Z]{2}$/.test(payoutCountry)) {
		return { ok: false, field: "payoutCountry", error: "Choose the country you'll be paid in." };
	}
	const sells = text(input.sells);
	if (sells.length < sellsLimit.min || sells.length > sellsLimit.max) {
		return {
			ok: false,
			field: "sells",
			error: `Tell us what you sell (${sellsLimit.min} to ${sellsLimit.max} characters).`,
		};
	}
	const website = text(input.website);
	let protocol = "";
	try {
		protocol = new URL(website).protocol;
	} catch {}
	if ((protocol !== "https:" && protocol !== "http:") || website.length > siteLimit.max) {
		return {
			ok: false,
			field: "website",
			error: "Enter a link to your website or social page, starting with https://.",
		};
	}
	return { ok: true, value: { shopName, email, payoutCountry, sells, website } };
}

const HOUR_MS = 60 * 60 * 1000;
const PER_ADDRESS_PER_HOUR = 5;
const PER_STORE_PER_DAY = 100;
const LIMIT_SECRET_KEY = "state:vendorApplySecret";

/**
 * The address a request came from: the last `x-forwarded-for` entry, which
 * the host's proxy adds. Earlier entries are whatever the client sent.
 */
export function clientAddress(request: Request): string | null {
	const forwarded = request.headers.get("x-forwarded-for");
	const last = forwarded?.split(",").pop()?.trim();
	return last || null;
}

async function limitKeys(ctx: PluginContext, address: string | null) {
	const day = `state:vendorApply:day:${new Date().toISOString().slice(0, 10)}`;
	if (!address) return { day, address: null };
	const secret = await getOrCreateSigningSecret(ctx, LIMIT_SECRET_KEY);
	return { day, address: `state:vendorApply:ip:${await hmacHex(secret, address)}` };
}

// shortcut: KV read-then-write, so a burst can pass a limit by a few. Fine for spam control.
/** Why a new application would be over a limit, or null. */
export async function applicationLimitError(
	ctx: PluginContext,
	address: string | null,
): Promise<string | null> {
	const keys = await limitKeys(ctx, address);
	if (((await ctx.kv.get<number>(keys.day)) ?? 0) >= PER_STORE_PER_DAY) {
		return "We're getting a lot of applications today. Please try again tomorrow.";
	}
	if (keys.address) {
		const since = Date.now() - HOUR_MS;
		const recent = ((await ctx.kv.get<number[]>(keys.address)) ?? []).filter((t) => t > since);
		if (recent.length >= PER_ADDRESS_PER_HOUR) {
			return "Too many applications from your network. Please try again in an hour.";
		}
	}
	return null;
}

/** Count a saved application against the limits. */
export async function countApplication(ctx: PluginContext, address: string | null): Promise<void> {
	const keys = await limitKeys(ctx, address);
	await ctx.kv.set(keys.day, ((await ctx.kv.get<number>(keys.day)) ?? 0) + 1);
	if (keys.address) {
		const since = Date.now() - HOUR_MS;
		const recent = ((await ctx.kv.get<number[]>(keys.address)) ?? []).filter((t) => t > since);
		await ctx.kv.set(keys.address, [...recent, Date.now()]);
	}
}

/** Whether `email` already belongs to a vendor or to an application of any status. */
export async function emailIsKnown(ctx: PluginContext, email: string): Promise<boolean> {
	if (await findVendorByEmail(ctx, email)) return true;
	const res = await applicationsStore(ctx).query({ where: { email }, limit: 1 });
	return res.items.length > 0;
}
