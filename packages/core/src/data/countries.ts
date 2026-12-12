/**
 * Re-export for admin and settings (bundled into `dist`). The table lives
 * in `src/astro` so storefront pages that ship as source can import it
 * from `@dashcommerce/core/astro`.
 */
export {
	COUNTRY_TABLE,
	type CountryInfo,
	getCountryInfo,
	getCountryName,
	isValidCountryCode,
} from "../astro/countries";
