/**
 * Live shipping rate providers — sibling plugins (print-on-demand) register
 * a quote function for the cart items they own.
 *
 * Registration mirrors payment providers: import-time
 * `registerShippingRateProvider`. Core calls them from `calculate.ts`,
 * `cart/shipping-methods` and `shipping/requote.ts`. Timeouts fall back to
 * the merchant's own rates. Quotes are cached per cart hash in KV.
 */

import type { PluginContext } from "emdash";
import type { Address, CartLineItem, CartState, ShippingRateOption } from "../types";

export const LIVE_RATE_TIMEOUT_MS = 2500;
export const LIVE_RATE_CACHE_TTL_MS = 5 * 60 * 1000;
export const LIVE_METHOD_PREFIX = "live:";
export const MIX_METHOD_JOIN = "++";

export interface ShippingRateQuoteInput {
	items: CartLineItem[];
	address: Address;
	currency: string;
	couponsGiveFreeShipping?: boolean;
}

export interface ShippingRateProviderRuntime {
	http: PluginContext["http"];
	log: PluginContext["log"];
	kv: PluginContext["kv"];
}

export interface ShippingRateProvider {
	id: string;
	label: string;
	/** Subset of cart lines this provider ships. Empty means none. */
	claimsItems(items: CartLineItem[]): CartLineItem[];
	quoteRates(
		input: ShippingRateQuoteInput,
		runtime: ShippingRateProviderRuntime,
	): Promise<ShippingRateOption[]>;
}

const registry = new Map<string, ShippingRateProvider>();

export interface RegisterShippingRateProviderOptions {
	override?: boolean;
}

export function registerShippingRateProvider(
	provider: ShippingRateProvider,
	options: RegisterShippingRateProviderOptions = {},
): void {
	if (!provider?.id || provider.id.trim() === "") {
		throw new Error("Cannot register a shipping rate provider with an empty ID");
	}
	if (registry.has(provider.id) && !options.override) {
		throw new Error(
			`Shipping rate provider "${provider.id}" is already registered. Pass { override: true } to replace it.`,
		);
	}
	registry.set(provider.id, provider);
}

export function getShippingRateProvider(id: string): ShippingRateProvider | undefined {
	return registry.get(id);
}

export function listShippingRateProviders(): ShippingRateProvider[] {
	return Array.from(registry.values());
}

/** Test helper: empty the registry. */
export function resetShippingRateProviders(): void {
	registry.clear();
}

export function liveMethodId(providerId: string, methodId: string): string {
	return `${LIVE_METHOD_PREFIX}${providerId}:${methodId}`;
}

export function mixMethodId(merchantId: string, liveId: string): string {
	return `mix:${merchantId}${MIX_METHOD_JOIN}${liveId}`;
}

export function namespacedLiveOptions(
	providerId: string,
	options: ShippingRateOption[],
): ShippingRateOption[] {
	return options.map((o) => ({
		...o,
		methodId: liveMethodId(providerId, o.methodId),
		label: o.label,
	}));
}

async function sha256Hex(text: string): Promise<string> {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	const bytes = new Uint8Array(buf);
	let hex = "";
	for (const b of bytes) hex += b.toString(16).padStart(2, "0");
	return hex;
}

export async function shippingCartHash(
	cart: Pick<CartState, "currency" | "items" | "coupons">,
	address: Address,
): Promise<string> {
	const lines = [...cart.items]
		.map((i) => ({
			productId: i.productId,
			variantId: i.variantId ?? "",
			quantity: i.quantity,
			weightGrams: i.weightGrams ?? 0,
			vendorId: i.vendorId ?? "",
			isDigital: i.isDigital,
		}))
		.sort((a, b) => `${a.productId}:${a.variantId}`.localeCompare(`${b.productId}:${b.variantId}`));
	const payload = JSON.stringify({
		currency: cart.currency,
		// The whole address and the same coupon rule providers are quoted with.
		address,
		freeShipping: cart.coupons.some((c) => c.freeShipping && !c.vendorId),
		lines,
		providers: listShippingRateProviders()
			.map((p) => p.id)
			.sort(),
	});
	return sha256Hex(payload);
}

interface CachedQuote {
	hashedAt: string;
	expiresAt: number;
	byProvider: Record<string, { ok: true; options: ShippingRateOption[] }>;
}

function cacheKey(hash: string): string {
	return `shipquote:${hash}`;
}

export async function readCachedQuotes(
	kv: PluginContext["kv"],
	hash: string,
): Promise<CachedQuote | null> {
	const row = await kv.get<CachedQuote>(cacheKey(hash));
	if (!row || typeof row.expiresAt !== "number" || Date.now() > row.expiresAt) return null;
	return row;
}

export async function writeCachedQuotes(
	kv: PluginContext["kv"],
	hash: string,
	byProvider: CachedQuote["byProvider"],
): Promise<void> {
	await kv.set(cacheKey(hash), {
		hashedAt: new Date().toISOString(),
		expiresAt: Date.now() + LIVE_RATE_CACHE_TTL_MS,
		byProvider,
	} satisfies CachedQuote);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const t = setTimeout(() => reject(new Error("shipping_rate_timeout")), ms);
		promise.then(
			(value) => {
				clearTimeout(t);
				resolve(value);
			},
			(err) => {
				clearTimeout(t);
				reject(err);
			},
		);
	});
}

export type ProviderQuoteResult =
	| { ok: true; options: ShippingRateOption[] }
	| { ok: false; reason: "timeout" | "error" };

export async function quoteProviderRates(
	provider: ShippingRateProvider,
	input: ShippingRateQuoteInput,
	runtime: ShippingRateProviderRuntime,
	timeoutMs: number = LIVE_RATE_TIMEOUT_MS,
): Promise<ProviderQuoteResult> {
	try {
		const raw = await withTimeout(provider.quoteRates(input, runtime), timeoutMs);
		const options = Array.isArray(raw) ? namespacedLiveOptions(provider.id, raw) : [];
		return { ok: true, options };
	} catch (err) {
		const timedOut = err instanceof Error && err.message === "shipping_rate_timeout";
		runtime.log.warn("shipping rate provider failed", {
			providerId: provider.id,
			reason: timedOut ? "timeout" : "error",
			error: err instanceof Error ? err.message : String(err),
		});
		return { ok: false, reason: timedOut ? "timeout" : "error" };
	}
}

export function partitionClaimedItems(items: CartLineItem[]): {
	unclaimed: CartLineItem[];
	claimed: Map<string, CartLineItem[]>;
} {
	const claimedIds = new Set<string>();
	const claimed = new Map<string, CartLineItem[]>();
	for (const provider of listShippingRateProviders()) {
		const owned = provider
			.claimsItems(items.filter((i) => !i.isDigital))
			.filter((i) => !claimedIds.has(i.lineId) && !i.isDigital);
		if (owned.length === 0) continue;
		for (const i of owned) claimedIds.add(i.lineId);
		claimed.set(provider.id, owned);
	}
	const unclaimed = items.filter((i) => !claimedIds.has(i.lineId) && !i.isDigital);
	return { unclaimed, claimed };
}
