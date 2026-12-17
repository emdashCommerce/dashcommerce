/**
 * A vendor is paid in one country. It is chosen before their payout account
 * exists, and only from the countries the store's payment provider says it
 * can pay.
 */

import type { PluginContext } from "emdash";
import {
	DEFAULT_PAYMENT_PROVIDER_ID,
	getPaymentProvider,
	loadPaymentProviderCredentials,
} from "../payment-provider";
import type {
	PaymentProvider,
	PaymentProviderCredentials,
	PaymentProviderRuntimeContext,
} from "../payment-provider/types";
import type { Vendor } from "../types";

export type PayoutCountryCheck =
	| { ok: true; country: string }
	| { ok: false; status: number; error: string };

/** Whether the vendor has a payout account with any provider. */
export function hasPayoutAccount(vendor: Vendor): boolean {
	return Boolean(vendor.stripeAccountId) || Object.keys(vendor.paymentAccounts ?? {}).length > 0;
}

/**
 * Settle the payout country for an account about to be attached to `vendor`
 * (null for a vendor not yet saved). `requested` is the caller's choice; a
 * vendor who already chose keeps their country when none is sent.
 *
 * Without a provider and its `credentials` there is nobody to ask, so only
 * the shape of the code is checked.
 */
export async function checkPayoutCountry(
	ctx: PluginContext,
	provider: PaymentProvider | null,
	credentials: PaymentProviderCredentials | null,
	vendor: Vendor | null,
	requested: unknown,
): Promise<PayoutCountryCheck> {
	const asked = typeof requested === "string" ? requested.trim().toUpperCase() : "";
	const country = asked || vendor?.payoutCountry || "";
	if (!/^[A-Z]{2}$/u.test(country)) {
		return {
			ok: false,
			status: 400,
			error: "Choose the vendor's payout country first (a two-letter country code).",
		};
	}
	if (vendor?.payoutCountry && vendor.payoutCountry !== country && hasPayoutAccount(vendor)) {
		return {
			ok: false,
			status: 409,
			error: `${vendor.name} is paid in ${vendor.payoutCountry}. Remove their payout account before choosing another country.`,
		};
	}

	const label = provider?.label ?? provider?.id ?? "The provider";
	let allowed: readonly string[] | null = null;
	if (provider?.listPayoutCountries && credentials) {
		try {
			allowed = await payoutCountriesOf(ctx, provider, credentials);
		} catch (err) {
			return {
				ok: false,
				status: 502,
				error: `Could not check where ${label} pays vendors: ${err instanceof Error ? err.message : String(err)}`,
			};
		}
	}
	if (allowed && !allowed.some((code) => code.toUpperCase() === country)) {
		return {
			ok: false,
			status: 400,
			error: `${label} cannot pay vendors in ${country}. It pays in ${allowed.join(", ")}.`,
		};
	}
	return { ok: true, country };
}

/** The store's payment provider, with its saved credentials. */
export async function activeProvider(ctx: PluginContext) {
	const id = (await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
	return {
		id,
		provider: getPaymentProvider(id) ?? null,
		credentials: await loadPaymentProviderCredentials(ctx.kv, id),
	};
}

const PAYOUT_COUNTRIES_TTL_MS = 60 * 60 * 1000;

/**
 * Where `provider` pays vendors, kept for an hour. The public apply form asks
 * on every visit, and each ask is a call to the provider on the store's key.
 * A failed ask is not kept.
 */
// shortcut: keyed by provider only, so new credentials show their list within the hour.
async function payoutCountriesOf(
	ctx: PluginContext,
	provider: PaymentProvider,
	credentials: PaymentProviderCredentials,
): Promise<readonly string[] | null> {
	const key = `cache:payoutCountries:${provider.id}`;
	const kept = await ctx.kv.get<{ at: number; countries: string[] | null }>(key);
	if (kept && Date.now() - kept.at < PAYOUT_COUNTRIES_TTL_MS) return kept.countries;
	const countries = await (provider.listPayoutCountries as NonNullable<
		PaymentProvider["listPayoutCountries"]
	>)(ctx, credentials);
	await ctx.kv.set(key, { at: Date.now(), countries: countries ? [...countries] : null });
	return countries;
}

/**
 * Where the active provider can pay vendors. Null: it cannot say, so any
 * country goes. Empty: it could not be asked just now.
 */
export async function listActivePayoutCountries(
	ctx: PluginContext,
): Promise<readonly string[] | null> {
	const { provider, credentials } = await activeProvider(ctx);
	if (!provider?.listPayoutCountries || !credentials) return null;
	try {
		return await payoutCountriesOf(ctx, provider, credentials);
	} catch {
		return [];
	}
}
