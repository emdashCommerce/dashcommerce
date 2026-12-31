/**
 * Shipping rate calculator.
 *
 * Given a cart + an ordered list of zones, pick the first zone whose
 * locations match the cart's shipping address, then return the list of
 * applicable method rates.
 */

import type { PluginContext } from "emdash";
import { REGION_TABLE, regionCode } from "../data/regions";
import { add, money, zero, type Money } from "../money";
import { areaKey, areaMatches } from "./areas";
import { postcodeMatches } from "./postcodes";
import type {
	Address,
	CartLineItem,
	CartState,
	PickupDetails,
	ShippingMethod,
	ShippingRateOption,
	ShippingZone,
} from "../types";
import {
	getShippingRateProvider,
	listShippingRateProviders,
	mixMethodId,
	partitionClaimedItems,
	quoteProviderRates,
	readCachedQuotes,
	shippingCartHash,
	writeCachedQuotes,
	type ProviderQuoteResult,
} from "./rate-provider";

/** Country and region codes match whatever their case or surrounding spaces. */
function normaliseCode(value: string | undefined): string {
	return (value ?? "").trim().toUpperCase();
}

/**
 * A region as a code, the way the cart stores it (see `regionCode`), so a
 * zone saved as "Lagos", "NG-LA" or "la" compares equal to an address in
 * `LA`.
 */
function regionKey(country: string, value: string | undefined): string {
	return normaliseCode(regionCode(normaliseCode(country), value ?? ""));
}

/**
 * How closely a zone matches the address: 0 not at all, 1 on the whole
 * country, 2 on one of the country's regions, 3 on its postcode, 4 on its
 * area (the address's `city`). A location that lists regions, postcodes or
 * areas matches only an address in one of them; a location listing several
 * needs all of them to match.
 */
function matchLevel(address: Address, zone: ShippingZone): 0 | 1 | 2 | 3 | 4 {
	const country = normaliseCode(address.country);
	const region = regionKey(country, address.region);
	let level: 0 | 1 | 2 | 3 | 4 = 0;
	for (const loc of zone.locations) {
		if (normaliseCode(loc.country) !== country) continue;
		const regions = loc.regions ?? [];
		const postcodes = loc.postcodes ?? [];
		const areas = loc.areas ?? [];
		const inRegion = region !== "" && regions.some((r) => regionKey(country, r) === region);
		if (regions.length > 0 && !inRegion) continue;
		if (postcodes.length > 0 && !postcodeMatches(address.postalCode, postcodes)) continue;
		if (areas.length > 0 && !areaMatches(address.city, areas)) continue;
		const here =
			areas.length > 0 ? 4 : postcodes.length > 0 ? 3 : regions.length > 0 ? 2 : 1;
		if (here > level) level = here;
	}
	return level;
}

export function matchesZone(address: Address, zone: ShippingZone): boolean {
	return matchLevel(address, zone) > 0;
}

/** What a zone matched the address on, most specific first. */
export type ZoneMatchReason = "area" | "postcode" | "region" | "country";

const MATCH_REASONS = [null, "country", "region", "postcode", "area"] as const;

/** Why `zone` covers the address, or `null` when it doesn't. */
export function zoneMatchReason(address: Address, zone: ShippingZone): ZoneMatchReason | null {
	return MATCH_REASONS[matchLevel(address, zone)];
}

/**
 * The first matching zone by `order`. Among matching zones with the same
 * order, one that names the address's area wins over one that names its
 * postcode, which wins over one that names its region, which wins over one
 * that covers the whole country, so a "Westlands" zone works next to a
 * "Nairobi" zone and a "Kenya" zone even when all are left on the default
 * order.
 */
export function pickZone(
	address: Address,
	zones: ShippingZone[],
): ShippingZone | null {
	const sorted = [...zones].sort((a, b) => a.order - b.order);
	let best: ShippingZone | null = null;
	let bestLevel = 0;
	for (const zone of sorted) {
		if (best && zone.order !== best.order) break;
		const level = matchLevel(address, zone);
		if (level > bestLevel) {
			best = zone;
			bestLevel = level;
		}
	}
	return best;
}

/**
 * The areas the zones list, by country: `country` holds those on locations
 * that name no region, and `regions` those on locations that do, by region
 * code. Each list keeps an area once (by `areaKey`) and is sorted by name.
 * Countries without areas are left out. Hosted checkout offers these.
 */
export function zoneAreas(
	zones: ShippingZone[],
): Record<string, { country: string[]; regions: Record<string, string[]> }> {
	const out: Record<string, { country: string[]; regions: Record<string, string[]> }> = {};
	const addTo = (list: string[], area: string) => {
		if (!list.some((a) => areaKey(a) === areaKey(area))) list.push(area);
	};
	for (const zone of zones) {
		for (const loc of zone.locations ?? []) {
			if (!loc.areas || loc.areas.length === 0) continue;
			const country = normaliseCode(loc.country);
			const entry = out[country] ?? { country: [], regions: {} };
			out[country] = entry;
			const regions = (loc.regions ?? []).map((r) => regionKey(country, r));
			for (const area of loc.areas) {
				if (regions.length === 0) addTo(entry.country, area);
				for (const region of regions) {
					const list = entry.regions[region] ?? [];
					entry.regions[region] = list;
					addTo(list, area);
				}
			}
		}
	}
	const byName = (a: string, b: string) => a.localeCompare(b);
	for (const entry of Object.values(out)) {
		entry.country.sort(byName);
		for (const list of Object.values(entry.regions)) list.sort(byName);
	}
	return out;
}

/**
 * The region codes the zones name, by country. Checkout asks for a region
 * only in these countries, and offers only these regions.
 */
export function zoneRegions(zones: ShippingZone[]): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const zone of zones) {
		for (const loc of zone.locations ?? []) {
			for (const raw of loc.regions ?? []) {
				const country = normaliseCode(loc.country);
				const region = regionKey(country, raw);
				if (!region) continue;
				const list = out[country] ?? [];
				out[country] = list;
				if (!list.includes(region)) list.push(region);
			}
		}
	}
	return out;
}

/**
 * The region to keep on a ship-to address, checked against the regions the
 * zones name in its country. A `CC-` prefix is dropped and a known name is
 * turned into its code, so `KE-30` and "Nairobi" both match a zone that
 * names `30`.
 *
 * A region the zones don't name is stored as no region, the same as
 * "Elsewhere" at hosted checkout, rather than refused: it has no rate of its
 * own, so the shopper gets the country-wide rate they would get anyway, and a
 * typed address isn't turned away for a spelling we don't know. A real
 * region the table knows (Mombasa, `28`) is kept as its code, so the address
 * still says where it goes. Countries whose zones name no regions are left
 * as given: there is nothing to check against.
 */
export function checkedRegion(country: string, value: string, zones: ShippingZone[]): string {
	const cc = normaliseCode(country);
	const named = zoneRegions(zones)[cc] ?? [];
	if (named.length === 0) return value.trim();
	const code = regionCode(cc, value);
	const match = named.find((r) => r === normaliseCode(code));
	if (match) return match;
	return REGION_TABLE[cc]?.regions.some((r) => r.code === code) ? code : "";
}

function cartSubtotal(items: CartLineItem[], currency: string): Money {
	let total = 0;
	for (const item of items) total += item.lineSubtotal.amount;
	return money(currency, total);
}

function cartWeightGrams(items: CartLineItem[]): number {
	let total = 0;
	for (const item of items) {
		const grams = item.weightGrams ?? 0;
		total += grams * item.quantity;
	}
	return total;
}

/** Copy only the pickup fields that hold text, so an empty method gives `{}`. */
export function pickupDetails(raw: PickupDetails | undefined): PickupDetails {
	const out: PickupDetails = {};
	if (raw?.location) out.location = raw.location;
	if (raw?.instructions) out.instructions = raw.instructions;
	if (raw?.hours) out.hours = raw.hours;
	return out;
}

/** Storage may hold `enabled` as 1. */
function isEnabled(method: ShippingMethod): boolean {
	return method.enabled === true || (method.enabled as unknown) === 1;
}

/** A title compared without case or extra spaces; "" when there is none. */
function titleKey(title: unknown): string {
	return typeof title === "string" ? title.trim().replace(/\s+/g, " ").toLowerCase() : "";
}

/**
 * The enabled methods checkout offers an address: those of the zone
 * `pickZone` picks, then the local pickup methods of every other zone that
 * covers the address, in zone order. So pickup set once on a country-wide
 * zone stays on offer where a region zone sets the delivery rate. A pickup
 * whose title the picked zone already offers is left out, so a pickup
 * copied into the narrower zone doesn't show twice. Delivery methods of
 * other zones are never offered: the picked zone's prices stand.
 */
export function methodsForAddress(
	address: Address,
	zones: ShippingZone[],
	methods: ShippingMethod[],
): { zone: ShippingZone; methods: ShippingMethod[] } | null {
	const zone = pickZone(address, zones);
	if (!zone) return null;
	const own = methods.filter((m) => m.zoneId === zone.id && isEnabled(m));
	const titles = new Set(own.map((m) => titleKey(m.title)));
	const pickups: ShippingMethod[] = [];
	const others = [...zones]
		.sort((a, b) => a.order - b.order)
		.filter((z) => z.id !== zone.id && matchesZone(address, z));
	for (const other of others) {
		for (const m of methods) {
			if (m.zoneId !== other.id || !isEnabled(m) || m.config.type !== "local_pickup") continue;
			const key = titleKey(m.title);
			if (key && titles.has(key)) continue;
			if (key) titles.add(key);
			pickups.push(m);
		}
	}
	return { zone, methods: [...own, ...pickups] };
}

export interface CalculateRatesInput {
	items: CartLineItem[];
	currency: string;
	methods: ShippingMethod[];
	couponsGiveFreeShipping?: boolean;
}

export function calculateRates(input: CalculateRatesInput): ShippingRateOption[] {
	const subtotal = cartSubtotal(input.items, input.currency);
	const weightGrams = cartWeightGrams(input.items);
	const options: ShippingRateOption[] = [];

	// A method priced in another currency can't be offered: its amount would
	// be added to a cart in a different currency and fail the totals.
	const inCartCurrency = (m: Money | undefined) => !m || m.currency === input.currency;

	for (const method of input.methods) {
		if (!method.enabled) continue;
		const cfg = method.config;
		const payable = method.payOnDelivery ? { payOnDelivery: true } : {};

		if (input.couponsGiveFreeShipping) {
			options.push({
				methodId: method.id,
				label: method.title,
				...payable,
				amount: zero(input.currency),
				...(cfg.type === "local_pickup" ? { pickup: pickupDetails(cfg.pickup) } : {}),
			});
			continue;
		}

		if (cfg.type === "flat_rate") {
			if (!inCartCurrency(cfg.amount)) continue;
			options.push({
				methodId: method.id,
				label: method.title,
				...payable,
				amount: cfg.amount,
			});
		} else if (cfg.type === "free_shipping") {
			const min = cfg.minimumAmount;
			if (!inCartCurrency(min)) continue;
			const qualifies = !min || subtotal.amount >= min.amount;
			if (qualifies) {
				options.push({
					methodId: method.id,
					label: method.title,
					...payable,
					amount: zero(input.currency),
				});
			}
		} else if (cfg.type === "local_pickup") {
			if (!inCartCurrency(cfg.amount)) continue;
			options.push({
				methodId: method.id,
				label: method.title,
				...payable,
				amount: cfg.amount ?? zero(input.currency),
				pickup: pickupDetails(cfg.pickup),
			});
		} else if (cfg.type === "weight_based") {
			if (cfg.currency !== input.currency || !inCartCurrency(cfg.base)) continue;
			const variable = money(cfg.currency, Math.round(cfg.perGram * weightGrams));
			options.push({
				methodId: method.id,
				label: method.title,
				...payable,
				amount: add(cfg.base, variable),
			});
		}
	}

	return options;
}

function combineMerchantAndLive(
	merchant: ShippingRateOption[],
	live: ShippingRateOption[],
): ShippingRateOption[] {
	if (live.length === 0) return merchant;
	if (merchant.length === 0) return live;
	const combined: ShippingRateOption[] = [];
	for (const m of merchant) {
		for (const l of live) {
			combined.push({
				methodId: mixMethodId(m.methodId, l.methodId),
				label: `${m.label} + ${l.label}`,
				amount: add(m.amount, l.amount),
				...(l.deliveryEstimate ? { deliveryEstimate: l.deliveryEstimate } : {}),
			});
		}
	}
	return combined;
}

export interface ResolveShippingRatesInput {
	ctx: PluginContext;
	cart: CartState;
	methods: ShippingMethod[];
	timeoutMs?: number;
}

/**
 * Merchant zone rates plus any registered live providers (POD, etc).
 *
 * Timeouts and provider errors fall back to `calculateRates` on the full
 * cart so mixed and provider-owned items still get the merchant flat rate.
 * Successful quotes are cached per cart hash.
 */
export async function resolveShippingRates(
	input: ResolveShippingRatesInput,
): Promise<ShippingRateOption[]> {
	const { ctx, cart, methods } = input;
	// A vendor's free-shipping coupon covers only that vendor's own fee.
	const couponsGiveFreeShipping = cart.coupons.some((c) => c.freeShipping && !c.vendorId);
	const merchantAll = () =>
		calculateRates({
			items: cart.items,
			currency: cart.currency,
			methods,
			couponsGiveFreeShipping,
		});

	if (!cart.shippingAddress || listShippingRateProviders().length === 0) {
		return calculateRates({
			items: cart.items,
			currency: cart.currency,
			methods,
			couponsGiveFreeShipping,
		});
	}

	const { unclaimed, claimed } = partitionClaimedItems(cart.items);
	if (claimed.size === 0) {
		return calculateRates({
			items: cart.items,
			currency: cart.currency,
			methods,
			couponsGiveFreeShipping,
		});
	}

	const hash = await shippingCartHash(cart, cart.shippingAddress);
	const cached = await readCachedQuotes(ctx.kv, hash);
	const byProvider: Record<string, { ok: true; options: ShippingRateOption[] }> = {
		...(cached?.byProvider ?? {}),
	};
	const runtime = { http: ctx.http, log: ctx.log, kv: ctx.kv };
	let cacheDirty = false;
	let fallbackAll = false;
	const live: ShippingRateOption[] = [];

	for (const [providerId, items] of claimed) {
		const provider = getShippingRateProvider(providerId);
		if (!provider) continue;
		const result: ProviderQuoteResult | { ok: true; options: ShippingRateOption[] } =
			byProvider[providerId] ??
			(await quoteProviderRates(
				provider,
				{
					items,
					address: cart.shippingAddress,
					currency: cart.currency,
					couponsGiveFreeShipping,
				},
				runtime,
				input.timeoutMs,
			));
		if (!byProvider[providerId] && result.ok) {
			byProvider[providerId] = result;
			cacheDirty = true;
		}
		if (!result.ok) {
			fallbackAll = true;
			break;
		}
		live.push(...result.options);
	}

	if (cacheDirty) {
		try {
			await writeCachedQuotes(ctx.kv, hash, byProvider);
		} catch (err) {
			ctx.log.warn("shipping rate cache write failed", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	if (fallbackAll) return merchantAll();

	const merchant =
		unclaimed.length > 0
			? calculateRates({
					items: unclaimed,
					currency: cart.currency,
					methods,
					couponsGiveFreeShipping,
				})
			: [];

	if (live.length === 0 && claimed.size > 0) return [];
	// The store's own physical lines need one of its methods, or they would ship unpriced.
	if (merchant.length === 0 && unclaimed.some((item) => !item.isDigital)) return [];
	return combineMerchantAndLive(merchant, live);
}
