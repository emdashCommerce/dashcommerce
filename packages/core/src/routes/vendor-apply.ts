/**
 * Applying to sell, from the storefront.
 *
 *   GET  vendor/apply  → { mode, payoutCountries } for the form
 *   POST vendor/apply  body: { shopName, email, payoutCountry, sells, website, company }
 *
 * Public, with no login. An accepted form always gets the same 202, so the
 * answer never says whether an email already sells here or has applied.
 * `company` is a honeypot: people never see it, so a form that fills it is
 * dropped without a word.
 */

import type { PluginContext, RouteContext } from "emdash";
import { sendApplicationReceived } from "../emails";
import type { VendorApplication } from "../types";
import { randomId } from "../util/ids";
import {
	applicationLimitError,
	applicationsStore,
	approveApplication,
	clientAddress,
	countApplication,
	emailIsKnown,
	parseApplication,
	vendorApplicationMode,
} from "../vendors/applications";
import {
	activeProvider,
	checkPayoutCountry,
	listActivePayoutCountries,
} from "../vendors/payout-country";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const RECEIVED = () => json({ status: "received" }, 202);

async function getApply(ctx: PluginContext): Promise<Response> {
	const mode = await vendorApplicationMode(ctx);
	return json({
		mode,
		payoutCountries: mode === "closed" ? null : await listActivePayoutCountries(ctx),
	});
}

async function postApply(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const mode = await vendorApplicationMode(ctx);
	if (mode === "closed") {
		return json({ error: "This marketplace isn't taking applications right now." }, 403);
	}
	const { input } = routeCtx;
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		return json({ error: "Send a JSON object." }, 400);
	}
	const form = input as Record<string, unknown>;
	if (typeof form.company === "string" && form.company.trim() !== "") return RECEIVED();

	const address = clientAddress(routeCtx.request);
	const limited = await applicationLimitError(ctx, address);
	if (limited) return json({ error: limited }, 429);

	const parsed = parseApplication(form);
	if (!parsed.ok) return json({ error: parsed.error, field: parsed.field }, 400);
	const { payoutCountry, ...fields } = parsed.value;

	const { provider, credentials } = await activeProvider(ctx);
	const payout = await checkPayoutCountry(ctx, provider, credentials, null, payoutCountry);
	if (!payout.ok && payout.status !== 502) {
		return json(
			{ error: "The store can't pay sellers in that country yet.", field: "payoutCountry" },
			400,
		);
	}
	if (await emailIsKnown(ctx, fields.email)) return RECEIVED();

	const now = new Date().toISOString();
	const application: VendorApplication = {
		...fields,
		// The provider could not be asked: the vendor chooses on their settings page.
		...(payout.ok ? { payoutCountry: payout.country } : {}),
		id: randomId(),
		status: "pending",
		createdAt: now,
		updatedAt: now,
	};
	await applicationsStore(ctx).put(application.id, application);
	await countApplication(ctx, address);

	// Open signup needs a way to reach the vendor; without email it waits for the operator.
	if (mode === "open" && ctx.email) await approveApplication(ctx, application.id);
	else if (mode === "approve") await sendApplicationReceived(ctx, application);
	return RECEIVED();
}

export const vendorApplyRoutes = {
	"vendor/apply": {
		public: true,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = (_c ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			if (routeCtx.request.method === "GET") return getApply(ctx);
			if (routeCtx.request.method === "POST") return postApply(ctx, routeCtx);
			return json({ error: "Method not allowed" }, 405);
		},
	},
};
