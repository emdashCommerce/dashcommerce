/**
 * Storefront checkout imports COUNTRY_TABLE from `@dashcommerce/core/astro`.
 * The table itself lives in `src/astro` so the npm tarball can resolve it.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COUNTRY_TABLE, isValidCountryCode } from "../src/astro/countries";
import { COUNTRY_TABLE as dataTable } from "../src/data/countries";

function source(relative: string): string {
	return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
}

describe("COUNTRY_TABLE", () => {
	it("is the same list from astro and from data re-exports", () => {
		expect(dataTable).toBe(COUNTRY_TABLE);
	});

	it("lists ISO-2 codes with names, including US", () => {
		expect(COUNTRY_TABLE.length).toBeGreaterThan(100);
		expect(COUNTRY_TABLE.every((c) => /^[A-Z]{2}$/.test(c.code) && c.name.length > 0)).toBe(true);
		expect(COUNTRY_TABLE.some((c) => c.code === "US" && c.name === "United States")).toBe(true);
		expect(COUNTRY_TABLE.some((c) => c.code === "NG" && c.name === "Nigeria")).toBe(true);
		expect(isValidCountryCode("US")).toBe(true);
		expect(isValidCountryCode("XX")).toBe(false);
	});

	it("is in name order, so every country list reads A to Z", () => {
		const names = COUNTRY_TABLE.map((c) => c.name);
		expect(names).toEqual([...names].sort((x, y) => x.localeCompare(y)));
	});

	it("is exported from @dashcommerce/core/astro", () => {
		const index = source("../src/astro/index.ts");
		expect(index).toContain('export { COUNTRY_TABLE, type CountryInfo } from "./countries"');
	});
});

describe("checkout country selects", () => {
	const form = source("../src/astro/components/HostedCheckoutForm.astro");
	const starter = source("../../starter/src/pages/checkout.astro");

	it("HostedCheckoutForm builds options from COUNTRY_TABLE", () => {
		expect(form).toContain('import { COUNTRY_TABLE } from "../countries"');
		expect(form).toContain('id="hc-country"');
		expect(form).toContain('id="hc-details-country"');
		expect(form).toContain("<select");
		expect(form).toContain("option value={c.code}");
		expect(form).toContain(
			'querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")',
		);
		expect(form).toContain("HTMLInputElement | HTMLSelectElement");
	});

	it("starter embedded checkout builds options from COUNTRY_TABLE", () => {
		expect(starter).toMatch(/import \{[^}]*COUNTRY_TABLE[^}]*\} from "@dashcommerce\/core\/astro"/);
		expect(starter).toContain('id="country"');
		expect(starter).toContain('id="bCountry"');
		expect(starter).toContain("<select");
		expect(starter).toContain("option value={c.code}");
	});
});
