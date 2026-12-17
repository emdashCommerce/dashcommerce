/**
 * Applications to sell on the marketplace: what the storefront form saves,
 * and the operator's approval that turns one into a vendor.
 */

import type { PluginContext } from "emdash";
import { VENDOR_APPLICATION_MODES, type VendorApplicationMode } from "../settings/schema";
import { isMarketplace } from "./readiness";

/** How sellers join right now. Closed on a store that is not a marketplace. */
export async function vendorApplicationMode(ctx: PluginContext): Promise<VendorApplicationMode> {
	if (!(await isMarketplace(ctx))) return "closed";
	const mode = await ctx.kv.get<string>("settings:vendorApplications");
	return VENDOR_APPLICATION_MODES.includes(mode as VendorApplicationMode)
		? (mode as VendorApplicationMode)
		: "approve";
}
