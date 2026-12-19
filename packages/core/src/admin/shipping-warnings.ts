/**
 * Set-up mistakes the Shipping page warns about, worked out from the zones
 * and methods it already loads. Checkout matches a zone only on a country
 * it lists, so these say where shoppers get no options, or options they
 * can't tell apart.
 */

import type { ShippingMethod, ShippingZone } from "../types";

/**
 * Countries that appear only in locations limited by region, postcode or
 * area: shoppers elsewhere in those countries see no shipping options.
 * Sorted ISO-2 codes. A zone with no locations covers nothing, so it
 * doesn't clear the warning.
 */
export function partlyCoveredCountries(zones: ShippingZone[]): string[] {
	const limited = new Set<string>();
	const whole = new Set<string>();
	for (const zone of zones) {
		for (const l of zone.locations) {
			const country = l.country.trim().toUpperCase();
			if (!country) continue;
			const narrowed =
				(l.regions?.length ?? 0) > 0 ||
				(l.postcodes?.length ?? 0) > 0 ||
				(l.areas?.length ?? 0) > 0;
			(narrowed ? limited : whole).add(country);
		}
	}
	return [...limited].filter((c) => !whole.has(c)).sort();
}

/** Zones with no locations: checkout never matches them. */
export function emptyZones(zones: ShippingZone[]): ShippingZone[] {
	return zones.filter((z) => z.locations.length === 0);
}

/**
 * Names shared by two or more of one zone's enabled methods (case and
 * extra spaces ignored), as the first of them writes it. Pass one
 * zone's methods: shoppers see one zone's options, so the same name in two
 * zones is fine. Disabled methods aren't offered, so they don't count.
 */
export function duplicateMethodNames(methods: ShippingMethod[]): string[] {
	const seen = new Map<string, { name: string; count: number }>();
	for (const m of methods) {
		if (!m.enabled) continue;
		const name = m.title.trim().replace(/\s+/g, " ");
		if (!name) continue;
		const key = name.toLowerCase();
		const entry = seen.get(key);
		if (entry) entry.count++;
		else seen.set(key, { name, count: 1 });
	}
	return [...seen.values()].filter((e) => e.count > 1).map((e) => e.name);
}
