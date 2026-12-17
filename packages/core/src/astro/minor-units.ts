/**
 * How many minor units one unit of a currency holds.
 *
 * shortcut: a copy of the sets and `minorUnitsFactor` in `src/money.ts`,
 * because `src/astro` ships as source and cannot import outside itself
 * (`bun run pack:check`). test/vendor-settings-ui.test.ts fails when the two
 * differ. Upgrade by moving the sets here and importing them in
 * `src/money.ts`, the way the server already imports `tax-rows.ts`.
 */

export const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
	"BIF",
	"CLP",
	"DJF",
	"GNF",
	"ISK",
	"JPY",
	"KMF",
	"KRW",
	"MGA",
	"PYG",
	"RWF",
	"UGX",
	"VND",
	"VUV",
	"XAF",
	"XOF",
	"XPF",
]);

export const THREE_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
	"BHD",
	"IQD",
	"JOD",
	"KWD",
	"LYD",
	"OMR",
	"TND",
]);

export function minorUnitsFactor(currency: string): number {
	const code = currency.toUpperCase();
	if (ZERO_DECIMAL_CURRENCIES.has(code)) return 1;
	if (THREE_DECIMAL_CURRENCIES.has(code)) return 1000;
	return 100;
}
