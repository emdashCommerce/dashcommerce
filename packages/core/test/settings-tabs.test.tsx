/**
 * The Settings page is split into tabs. A setting with an unsaved change
 * or an error on a tab that isn't open is counted on that tab, so it
 * can't be missed.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsTabBar, TABS, tabForKey, tabMarks } from "../src/admin/pages/SettingsPage";

function bar(errorKeys: string[] = [], dirtyKeys: string[] = [], active = "general" as const) {
	return renderToStaticMarkup(
		<SettingsTabBar
			tabs={TABS}
			active={active}
			marks={tabMarks(dirtyKeys, errorKeys)}
			onSelect={() => {}}
		/>,
	);
}

/** The markup of one tab button. */
function tabHtml(html: string, id: string): string {
	const match = html.match(new RegExp(`<button[^>]*id="dc-settings-tab-${id}"[\\s\\S]*?</button>`));
	if (!match) throw new Error(`no tab ${id}`);
	return match[0];
}

describe("Settings tabs", () => {
	it("renders a tablist with every tab, the open one selected", () => {
		const html = bar();
		expect(html).toContain('role="tablist"');
		expect(html).toContain('aria-label="Settings"');
		for (const label of [
			"General",
			"Payments",
			"Multi-vendor",
			"Reviews",
			"Downloads",
			"Marketing",
		]) {
			expect(html).toContain(`>${label}<`);
		}
		expect(tabHtml(html, "general")).toContain('aria-selected="true"');
		expect(tabHtml(html, "payments")).toContain('aria-selected="false"');
		expect(html).not.toContain("data-mark");
	});

	it("flags an error on a tab that isn't open", () => {
		const html = bar(["downloadMaxUses"]);
		const downloads = tabHtml(html, "downloads");
		expect(downloads).toContain('data-mark="error"');
		expect(downloads).toContain("(1 error)");
		expect(tabHtml(html, "general")).not.toContain("data-mark");
	});

	it("counts unsaved changes per tab, and errors win over them", () => {
		const html = bar(
			["stripeSecretKey"],
			["abandonedCartDelayHours", "abandonedCartTokenTtlDays", "stripeSecretKey"],
		);
		expect(tabHtml(html, "marketing")).toContain("(2 unsaved changes)");
		expect(tabHtml(html, "marketing")).toContain('data-mark="unsaved"');
		expect(tabHtml(html, "payments")).toContain('data-mark="error"');
	});

	it("puts every setting on the tab that edits it", () => {
		expect(tabForKey("storeCountry")).toBe("general");
		expect(tabForKey("enabledCurrencies")).toBe("general");
		expect(tabForKey("defaultCurrency")).toBe("general");
		expect(tabForKey("currencyByCountry")).toBe("general");
		expect(tabForKey("paymentProvider")).toBe("payments");
		expect(tabForKey("checkoutMode")).toBe("payments");
		expect(tabForKey("stripeWebhookSecret")).toBe("payments");
		expect(tabForKey("pesapalSecretKey")).toBe("payments");
		expect(tabForKey("connectEnabled")).toBe("connect");
		expect(tabForKey("connectPlatformFeePercent")).toBe("connect");
		expect(tabForKey("reviewsRequireApproval")).toBe("reviews");
		expect(tabForKey("downloadTokenTtlHours")).toBe("downloads");
		expect(tabForKey("downloadGrantExpiryDays")).toBe("downloads");
		expect(tabForKey("abandonedCartDelayHours")).toBe("marketing");
		expect(tabForKey("counterSalesEnabled")).toBe("counter");
		expect(tabForKey("counterIdleMinutes")).toBe("counter");
		expect(tabForKey("storeEmail")).toBe("counter");
	});
});
