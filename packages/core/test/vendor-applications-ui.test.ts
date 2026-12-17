/**
 * The logic behind the vendor application screens: the admin's Applications
 * section and setting, and the storefront form.
 */

import { describe, expect, it } from "bun:test";
import { tabForKey, vendorSignupShown } from "../src/admin/pages/SettingsPage";
import { APPLICATION_MODE_LABELS, applicationAge } from "../src/admin/vendor-applications";
import { VENDOR_APPLICATION_MODES } from "../src/settings/schema";
import * as form from "../src/astro/vendor-apply";
import { APPLICATION_LIMITS, parseApplication } from "../src/vendors/applications";

describe("the signup setting in admin", () => {
	it("sits on the Multi-vendor tab", () => {
		expect(tabForKey("vendorApplications")).toBe("connect");
	});

	it("shows wherever the store takes applications, as the server decides", () => {
		expect(vendorSignupShown("stripe", false)).toBe(false);
		expect(vendorSignupShown("stripe", true)).toBe(true);
		// A provider that is not Stripe makes the store a marketplace, Connect or not.
		expect(vendorSignupShown("paystack", false)).toBe(true);
		expect(vendorSignupShown("flutterwave", false)).toBe(true);
	});

	it("names every mode", () => {
		expect(Object.keys(APPLICATION_MODE_LABELS).sort()).toEqual(
			[...VENDOR_APPLICATION_MODES].sort(),
		);
		expect(APPLICATION_MODE_LABELS).toEqual({
			approve: "Approve each application",
			open: "Anyone can sign up",
			closed: "Closed",
		});
	});
});

describe("how long ago someone applied", () => {
	const now = Date.parse("2026-12-17T12:00:00Z");
	it("reads naturally", () => {
		expect(applicationAge("2026-12-17T11:59:30Z", now)).toBe("just now");
		expect(applicationAge("2026-12-17T11:45:00Z", now)).toBe("15 minutes ago");
		expect(applicationAge("2026-12-17T09:00:00Z", now)).toBe("3 hours ago");
		expect(applicationAge("2026-12-16T11:00:00Z", now)).toBe("1 day ago");
		expect(applicationAge("2026-12-15T12:00:00Z", now)).toBe("2 days ago");
	});
});

describe("the storefront application form", () => {
	const filled = {
		shopName: " Ada Crafts ",
		email: " Ada@Example.com ",
		payoutCountry: "ke",
		sells: "Hand-thrown pottery and mugs",
		website: "https://instagram.com/adacrafts",
		company: "",
	};

	it("keeps the same field limits as the server", () => {
		expect(form.APPLICATION_LIMITS).toEqual(APPLICATION_LIMITS);
	});

	it("sends the fields trimmed, with the email lowercased", () => {
		expect(form.applicationPayload(filled)).toEqual({
			body: {
				shopName: "Ada Crafts",
				email: "ada@example.com",
				payoutCountry: "KE",
				sells: "Hand-thrown pottery and mugs",
				website: "https://instagram.com/adacrafts",
				company: "",
			},
		});
	});

	it("agrees with the server about what is wrong", () => {
		for (const [field, value] of [
			["shopName", "A"],
			["email", "nope"],
			["payoutCountry", ""],
			["sells", "Pots"],
			["website", ""],
			["website", "ftp://example.com"],
		] as const) {
			const browser = form.applicationPayload({ ...filled, [field]: value });
			const server = parseApplication({ ...filled, [field]: value });
			expect({ field, browser: "field" in browser && browser.field }).toEqual({
				field,
				browser: field,
			});
			expect(!server.ok && server.field).toBe(field);
		}
	});

	it("reads the server's answer", () => {
		expect(form.applyResultView(202, { status: "received" })).toEqual({ kind: "done" });
		expect(
			form.applyResultView(400, { error: "Enter a valid email address.", field: "email" }),
		).toEqual({
			kind: "error",
			field: "email",
			message: "Enter a valid email address.",
		});
		expect(form.applyResultView(429, { error: "Too many." })).toEqual({
			kind: "error",
			message: "Too many.",
		});
		expect(form.applyResultView(500, null)).toEqual({
			kind: "error",
			message: "Something went wrong. Please try again.",
		});
	});
});
