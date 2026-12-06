/**
 * The shop's time zone for emails, worked out from its country setting.
 *
 * EmDash 1.6 has a site time zone setting but doesn't give plugins access to
 * it, so core uses the shop country (`settings:storeCountry`) when that
 * country has a single time zone. Countries with several (the US, Canada,
 * Australia, Brazil, Mexico, Russia, Indonesia and others) aren't listed, and
 * emails fall back to UTC there.
 */

import type { PluginContext } from "emdash";

/** ISO 3166-1 alpha-2 → IANA zone, for countries with one time zone. */
const SINGLE_ZONE: Readonly<Record<string, string>> = {
	// Africa
	AO: "Africa/Luanda",
	BF: "Africa/Ouagadougou",
	BI: "Africa/Bujumbura",
	BJ: "Africa/Porto-Novo",
	BW: "Africa/Gaborone",
	CI: "Africa/Abidjan",
	CM: "Africa/Douala",
	DZ: "Africa/Algiers",
	EG: "Africa/Cairo",
	ER: "Africa/Asmara",
	ET: "Africa/Addis_Ababa",
	GA: "Africa/Libreville",
	GH: "Africa/Accra",
	GM: "Africa/Banjul",
	GN: "Africa/Conakry",
	KE: "Africa/Nairobi",
	LR: "Africa/Monrovia",
	LS: "Africa/Maseru",
	LY: "Africa/Tripoli",
	MA: "Africa/Casablanca",
	MG: "Indian/Antananarivo",
	ML: "Africa/Bamako",
	MU: "Indian/Mauritius",
	MW: "Africa/Blantyre",
	MZ: "Africa/Maputo",
	NA: "Africa/Windhoek",
	NE: "Africa/Niamey",
	NG: "Africa/Lagos",
	RW: "Africa/Kigali",
	SD: "Africa/Khartoum",
	SL: "Africa/Freetown",
	SN: "Africa/Dakar",
	SO: "Africa/Mogadishu",
	SS: "Africa/Juba",
	SZ: "Africa/Mbabane",
	TG: "Africa/Lome",
	TN: "Africa/Tunis",
	TZ: "Africa/Dar_es_Salaam",
	UG: "Africa/Kampala",
	ZA: "Africa/Johannesburg",
	ZM: "Africa/Lusaka",
	ZW: "Africa/Harare",
	// Europe
	AT: "Europe/Vienna",
	BE: "Europe/Brussels",
	BG: "Europe/Sofia",
	CH: "Europe/Zurich",
	CY: "Asia/Nicosia",
	CZ: "Europe/Prague",
	DE: "Europe/Berlin",
	DK: "Europe/Copenhagen",
	EE: "Europe/Tallinn",
	FI: "Europe/Helsinki",
	FR: "Europe/Paris",
	GB: "Europe/London",
	GR: "Europe/Athens",
	HR: "Europe/Zagreb",
	HU: "Europe/Budapest",
	IE: "Europe/Dublin",
	IS: "Atlantic/Reykjavik",
	IT: "Europe/Rome",
	LT: "Europe/Vilnius",
	LU: "Europe/Luxembourg",
	LV: "Europe/Riga",
	MT: "Europe/Malta",
	NL: "Europe/Amsterdam",
	NO: "Europe/Oslo",
	PL: "Europe/Warsaw",
	RO: "Europe/Bucharest",
	RS: "Europe/Belgrade",
	SE: "Europe/Stockholm",
	SI: "Europe/Ljubljana",
	SK: "Europe/Bratislava",
	TR: "Europe/Istanbul",
	UA: "Europe/Kyiv",
	// Asia and the Middle East
	AE: "Asia/Dubai",
	BD: "Asia/Dhaka",
	BH: "Asia/Bahrain",
	CN: "Asia/Shanghai",
	HK: "Asia/Hong_Kong",
	IL: "Asia/Jerusalem",
	IN: "Asia/Kolkata",
	JO: "Asia/Amman",
	JP: "Asia/Tokyo",
	KR: "Asia/Seoul",
	KW: "Asia/Kuwait",
	LB: "Asia/Beirut",
	LK: "Asia/Colombo",
	MY: "Asia/Kuala_Lumpur",
	NP: "Asia/Kathmandu",
	OM: "Asia/Muscat",
	PH: "Asia/Manila",
	PK: "Asia/Karachi",
	QA: "Asia/Qatar",
	SA: "Asia/Riyadh",
	SG: "Asia/Singapore",
	TH: "Asia/Bangkok",
	TW: "Asia/Taipei",
	VN: "Asia/Ho_Chi_Minh",
	// Americas and Oceania
	CO: "America/Bogota",
	CR: "America/Costa_Rica",
	DO: "America/Santo_Domingo",
	GT: "America/Guatemala",
	JM: "America/Jamaica",
	PA: "America/Panama",
	PE: "America/Lima",
	PR: "America/Puerto_Rico",
	TT: "America/Port_of_Spain",
	UY: "America/Montevideo",
	VE: "America/Caracas",
	NZ: "Pacific/Auckland",
};

/** The zone for a country, or `undefined` when it has several or is unknown. */
export function timeZoneForCountry(country: string | null | undefined): string | undefined {
	return country ? SINGLE_ZONE[country.trim().toUpperCase()] : undefined;
}

/** The shop's time zone, or `undefined` (emails then use UTC). */
export async function shopTimeZone(ctx: PluginContext): Promise<string | undefined> {
	try {
		return timeZoneForCountry(await ctx.kv.get<string>("settings:storeCountry"));
	} catch {
		return undefined;
	}
}
