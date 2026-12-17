/**
 * The storefront's vendor application form, as far as it can be checked
 * without a browser. The server checks everything again; this only saves the
 * applicant a round trip.
 */

/** A copy of the server's limits (src/vendors/applications.ts), kept equal by a test. */
export const APPLICATION_LIMITS = {
	shopName: { min: 2, max: 80 },
	sells: { min: 10, max: 1000 },
	website: { max: 300 },
} as const;

export type ApplicationField = "shopName" | "email" | "payoutCountry" | "sells" | "website";

export interface ApplicationBody {
	shopName: string;
	email: string;
	payoutCountry: string;
	sells: string;
	website: string;
	/** The honeypot, sent as typed: people leave it empty. */
	company: string;
}

/** What `GET vendor/apply` answers. */
export interface ApplyInfo {
	mode: "approve" | "open" | "closed";
	payoutCountries: string[] | null;
}

const isWebLink = (value: string): boolean => {
	try {
		const { protocol } = new URL(value);
		return protocol === "https:" || protocol === "http:";
	} catch {
		return false;
	}
};

/** The request body, or the first field that is wrong and why. */
export function applicationPayload(
	form: Record<string, string>,
): { body: ApplicationBody } | { field: ApplicationField; error: string } {
	const get = (key: string) => (form[key] ?? "").trim();
	const { shopName: name, sells: about, website: site } = APPLICATION_LIMITS;
	const body: ApplicationBody = {
		shopName: get("shopName"),
		email: get("email").toLowerCase(),
		payoutCountry: get("payoutCountry").toUpperCase(),
		sells: get("sells"),
		website: get("website"),
		company: form.company ?? "",
	};
	if (body.shopName.length < name.min || body.shopName.length > name.max) {
		return {
			field: "shopName",
			error: `Enter your shop's name (${name.min} to ${name.max} characters).`,
		};
	}
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) {
		return { field: "email", error: "Enter a valid email address." };
	}
	if (!/^[A-Z]{2}$/.test(body.payoutCountry)) {
		return { field: "payoutCountry", error: "Choose the country you'll be paid in." };
	}
	if (body.sells.length < about.min || body.sells.length > about.max) {
		return {
			field: "sells",
			error: `Tell us what you sell (${about.min} to ${about.max} characters).`,
		};
	}
	if (!isWebLink(body.website) || body.website.length > site.max) {
		return {
			field: "website",
			error: "Enter a link to your website or social page, starting with https://.",
		};
	}
	return { body };
}

/** What the form shows after `POST vendor/apply` answers. */
export function applyResultView(
	status: number,
	body: unknown,
): { kind: "done" } | { kind: "error"; field?: string; message: string } {
	if (status === 202) return { kind: "done" };
	const answer = (body ?? {}) as { error?: unknown; field?: unknown };
	const message =
		typeof answer.error === "string" ? answer.error : "Something went wrong. Please try again.";
	return typeof answer.field === "string"
		? { kind: "error", field: answer.field, message }
		: { kind: "error", message };
}
