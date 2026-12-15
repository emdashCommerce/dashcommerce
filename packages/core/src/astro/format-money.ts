/**
 * Currency-aware money formatting for the storefront islands, which ship as
 * source and can only import files that are packed alongside them.
 * The minor-unit scale comes from the currency itself, so a zero-decimal
 * currency such as JPY is shown whole (1100, not 11.00).
 */

export interface MoneyLike {
	amount: number;
	currency: string;
}

export function formatMoneyAmount(m: MoneyLike, locale = "en-US"): string {
	try {
		const format = new Intl.NumberFormat(locale, { style: "currency", currency: m.currency });
		const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
		return format.format(m.amount / 10 ** digits);
	} catch {
		return `${m.currency} ${m.amount / 100}`;
	}
}
