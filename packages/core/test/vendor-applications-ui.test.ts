/**
 * The logic behind the vendor application screens: the admin's Applications
 * section and setting, and the storefront form.
 */

import { describe, expect, it } from "bun:test";
import { tabForKey } from "../src/admin/pages/SettingsPage";
import { APPLICATION_MODE_LABELS, applicationAge } from "../src/admin/vendor-applications";
import { VENDOR_APPLICATION_MODES } from "../src/settings/schema";

describe("the signup setting in admin", () => {
	it("sits on the Multi-vendor tab", () => {
		expect(tabForKey("vendorApplications")).toBe("connect");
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
