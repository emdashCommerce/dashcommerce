/**
 * The token in a vendor's settings link.
 *
 * Same compact HMAC-SHA256 style as the download and cart-restore tokens,
 * with a signing secret of its own in KV:
 * `{vendorId}.{nonce}.{expMs}.{sigHex}`, signed over the first three parts.
 * The nonce is `Vendor.settingsLinkNonce`, replaced whenever the operator
 * sends a link, so a new link ends every earlier one.
 */

import type { PluginContext } from "emdash";
import {
	constantTimeEqualBytes,
	getOrCreateSigningSecret,
	hexToBytes,
	hmacHex,
} from "../downloads/tokens";
import { sendVendorSettingsLink } from "../emails";
import type { Vendor } from "../types";
import { randomId } from "../util/ids";
import { getPublicSiteUrl } from "../util/site-url";
import { getVendor, updateVendor } from "./onboarding";

const SECRET_KEY = "state:vendorSettingsSigningSecret";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function issueVendorSettingsToken(
	ctx: PluginContext,
	vendorId: string,
	nonce: string,
): Promise<{ token: string; expiresAt: number }> {
	const expiresAt = Date.now() + TTL_MS;
	const body = `${vendorId}.${nonce}.${expiresAt}`;
	const sig = await hmacHex(await getOrCreateSigningSecret(ctx, SECRET_KEY), body);
	return { token: `${body}.${sig}`, expiresAt };
}

/** Whether `current` is still the vendor `verified` was when their token was accepted. */
export function sameSettingsLink(current: Vendor, verified: Vendor): boolean {
	return !current.suspended && current.settingsLinkNonce === verified.settingsLinkNonce;
}

/**
 * The vendor `token` is for, or null. Null does not say why: a malformed,
 * altered, expired or replaced token, a vendor who is gone and one who is
 * suspended are all the same to the caller.
 *
 * The signature is checked before the vendor is read, so a request without
 * a valid one costs one KV read and no storage.
 */
export async function verifyVendorSettingsToken(
	ctx: PluginContext,
	token: string | null,
): Promise<Vendor | null> {
	const parts = (token ?? "").split(".");
	if (parts.length !== 4) return null;
	const [vendorId, nonce, expStr, sig] = parts as [string, string, string, string];
	// hexToBytes reads anything that is not hex as zero bytes.
	if (!/^[0-9a-f]{64}$/.test(sig)) return null;
	const secret = await ctx.kv.get<string>(SECRET_KEY);
	if (!secret) return null;
	const expected = await hmacHex(secret, `${vendorId}.${nonce}.${expStr}`);
	if (!constantTimeEqualBytes(hexToBytes(expected), hexToBytes(sig))) return null;
	const exp = Number(expStr);
	if (!Number.isFinite(exp) || Date.now() > exp) return null;
	const vendor = await getVendor(ctx, vendorId);
	if (!vendor || vendor.suspended || vendor.settingsLinkNonce !== nonce) return null;
	return vendor;
}

/**
 * Send `vendorId` a new settings link, which ends every link sent before.
 * Null when the vendor is gone. `emailed` says whether the mail transport
 * took it; the link is returned either way for the operator to pass on.
 */
export async function sendSettingsLink(
	ctx: PluginContext,
	vendorId: string,
	variant: "settings" | "approved" = "settings",
): Promise<{ vendor: Vendor; url: string; expiresAt: number; emailed: boolean } | null> {
	const nonce = randomId();
	const vendor = await updateVendor(ctx, vendorId, (current) => ({
		...current,
		settingsLinkNonce: nonce,
	}));
	if (!vendor) return null;
	const { token, expiresAt } = await issueVendorSettingsToken(ctx, vendor.id, nonce);
	// In the fragment, which browsers keep out of requests, logs and referrers.
	const url = `${getPublicSiteUrl(ctx)}/vendor/settings#token=${encodeURIComponent(token)}`;
	const emailed = await sendVendorSettingsLink(ctx, vendor, url, expiresAt, variant);
	return { vendor, url, expiresAt, emailed };
}
