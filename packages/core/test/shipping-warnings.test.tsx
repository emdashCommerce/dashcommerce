import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { CoverageWarnings, ZoneEditor, ZoneWarnings } from "../src/admin/pages/ShippingPage";
import {
	duplicateMethodNames,
	emptyZones,
	partlyCoveredCountries,
} from "../src/admin/shipping-warnings";
import type { ShippingMethod, ShippingZone, ShippingZoneLocation } from "../src/types";

const AT = "2026-12-19T00:00:00.000Z";

function zone(id: string, locations: ShippingZoneLocation[]): ShippingZone {
	return { id, name: id, locations, order: 0, createdAt: AT, updatedAt: AT };
}

let nextId = 0;

function method(title: string, enabled = true, zoneId = "z1"): ShippingMethod {
	nextId++;
	return {
		id: `${zoneId}-m${nextId}`,
		zoneId,
		type: "flat_rate",
		title,
		enabled,
		config: { type: "flat_rate", amount: { currency: "KES", amount: 20000 } },
		order: 0,
	} as ShippingMethod;
}

describe("partlyCoveredCountries", () => {
	it("warns for a country limited by county, postcode or area", () => {
		expect(partlyCoveredCountries([zone("a", [{ country: "KE", regions: ["30"] }])])).toEqual([
			"KE",
		]);
		expect(partlyCoveredCountries([zone("a", [{ country: "GB", postcodes: ["SW1"] }])])).toEqual([
			"GB",
		]);
		expect(partlyCoveredCountries([zone("a", [{ country: "UG", areas: ["Kampala"] }])])).toEqual([
			"UG",
		]);
	});

	it("a country-wide location in another zone clears it", () => {
		const zones = [
			zone("nairobi", [{ country: "KE", regions: ["30"] }]),
			zone("kenya", [{ country: "KE" }]),
		];
		expect(partlyCoveredCountries(zones)).toEqual([]);
	});

	it("two limited zones for one country still warn, once, sorted", () => {
		const zones = [
			zone("nairobi", [{ country: "KE", regions: ["30"] }]),
			zone("mombasa", [
				{ country: "KE", regions: ["1"] },
				{ country: "UG", areas: ["Kampala"] },
			]),
		];
		expect(partlyCoveredCountries(zones)).toEqual(["KE", "UG"]);
	});

	it("a zone with no countries does not clear it", () => {
		const zones = [zone("empty", []), zone("nairobi", [{ country: "KE", regions: ["30"] }])];
		expect(partlyCoveredCountries(zones)).toEqual(["KE"]);
	});

	it("compares country codes regardless of case", () => {
		const zones = [
			zone("nairobi", [{ country: "KE", regions: ["30"] }]),
			zone("kenya", [{ country: "ke" }]),
		];
		expect(partlyCoveredCountries(zones)).toEqual([]);
	});
});

describe("emptyZones", () => {
	it("lists only zones with no locations", () => {
		const empty = zone("empty", []);
		expect(emptyZones([empty, zone("kenya", [{ country: "KE" }])])).toEqual([empty]);
	});
});

describe("duplicateMethodNames", () => {
	it("finds names two enabled methods share, ignoring case and spaces", () => {
		expect(
			duplicateMethodNames([
				method("Standard shipping"),
				method(" standard SHIPPING "),
				method("Express"),
			]),
		).toEqual(["Standard shipping"]);
	});

	it("treats runs of spaces inside a name as one, as shoppers see it", () => {
		expect(
			duplicateMethodNames([method("Standard  shipping"), method("Standard shipping")]),
		).toEqual(["Standard shipping"]);
	});

	it("ignores disabled methods and blank names", () => {
		expect(duplicateMethodNames([method("Standard"), method("Standard", false)])).toEqual([]);
		expect(duplicateMethodNames([method(" "), method("")])).toEqual([]);
	});
});

describe("Shipping page warnings", () => {
	it("names the partly covered country and offers a country-wide zone", () => {
		const html = renderToStaticMarkup(
			<CoverageWarnings
				zones={[zone("nairobi", [{ country: "KE", regions: ["30"] }])]}
				onAddCountryZone={() => {}}
			/>,
		);
		expect(html).toContain("Kenya: only part of the country has shipping");
		expect(html).toContain("Shoppers in this country outside the places your zones list");
		expect(html).toContain("Add a zone for the whole country");
	});

	it("shows nothing when every country is covered whole", () => {
		const html = renderToStaticMarkup(
			<CoverageWarnings zones={[zone("kenya", [{ country: "KE" }])]} onAddCountryZone={() => {}} />,
		);
		expect(html).toBe("");
	});

	it("warns on a zone with no countries", () => {
		const html = renderToStaticMarkup(<ZoneWarnings zone={zone("empty", [])} methods={[]} />);
		expect(html).toContain("This zone has no countries, so checkout never uses it.");
	});

	it("reads correctly for country names that need an article", () => {
		const html = renderToStaticMarkup(
			<CoverageWarnings
				zones={[zone("ca", [{ country: "US", regions: ["CA"] }])]}
				onAddCountryZone={() => {}}
			/>,
		);
		expect(html).toContain("United States: only part of the country has shipping");
		expect(html).not.toMatch(/in United States|a United States/);
	});

	it("warns once per name options share in one zone", () => {
		const html = renderToStaticMarkup(
			<ZoneWarnings
				zone={zone("kenya", [{ country: "KE" }])}
				methods={[method("Standard shipping"), method("standard shipping")]}
			/>,
		);
		expect(html.match(/More than one of this zone&#x27;s options is called/g)?.length).toBe(1);
		expect(html).toContain("Standard shipping");
	});

	it("shows nothing for a zone set up well", () => {
		const html = renderToStaticMarkup(
			<ZoneWarnings
				zone={zone("kenya", [{ country: "KE" }])}
				methods={[method("Standard"), method("Express")]}
			/>,
		);
		expect(html).toBe("");
	});

	it("a new zone from a warning starts with that country and its name", () => {
		const html = renderToStaticMarkup(
			<ZoneEditor initial={null} startCountry="KE" onClose={() => {}} onSave={async () => {}} />,
		);
		expect(html).toContain('value="Kenya"');
		expect(html).toContain("Postcodes in Kenya");
	});

	it("the page no longer promises an everywhere fallback", () => {
		const src = readFileSync(
			fileURLToPath(new URL("../src/admin/pages/ShippingPage.tsx", import.meta.url)),
			"utf8",
		);
		expect(src).not.toMatch(/everywhere/i);
		expect(src).toContain("A zone with none matches no address.");
		expect(src).toContain('"No countries"');
	});
});
