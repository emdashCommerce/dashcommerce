/**
 * Long admin pages (Vendors, Reports, Tax, a customer) are split into tabs
 * with one shared, accessible tab bar. Every panel stays mounted and only
 * the open one shows, so filters and half-typed forms survive a switch.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TabBar, TabPanel } from "../src/admin/ui/Tabs";

const TABS = [
	{ id: "vendors", label: "Vendors" },
	{ id: "applications", label: "Applications (2)" },
	{ id: "add", label: "Add a vendor" },
] as const;

function tabHtml(html: string, id: string): string {
	const match = html.match(new RegExp(`<button[^>]*id="dc-vendors-tab-${id}"[\\s\\S]*?</button>`));
	if (!match) throw new Error(`no tab ${id}`);
	return match[0];
}

describe("admin tab bar", () => {
	it("renders a labelled tablist with the open tab selected and focusable", () => {
		const html = renderToStaticMarkup(
			<TabBar
				idPrefix="dc-vendors"
				label="Vendors"
				tabs={TABS}
				active="applications"
				onSelect={() => {}}
			/>,
		);
		expect(html).toContain('role="tablist"');
		expect(html).toContain('aria-label="Vendors"');
		const open = tabHtml(html, "applications");
		expect(open).toContain('role="tab"');
		expect(open).toContain('aria-selected="true"');
		expect(open).toContain('tabindex="0"');
		expect(open).toContain('aria-controls="dc-vendors-panel-applications"');
		expect(open).toContain(">Applications (2)<");
		const closed = tabHtml(html, "vendors");
		expect(closed).toContain('aria-selected="false"');
		expect(closed).toContain('tabindex="-1"');
	});

	it("keeps a closed panel in the page but hidden", () => {
		const html = renderToStaticMarkup(
			<>
				<TabPanel idPrefix="dc-vendors" id="vendors" active="add">
					<p>vendor list</p>
				</TabPanel>
				<TabPanel idPrefix="dc-vendors" id="add" active="add">
					<p>add form</p>
				</TabPanel>
			</>,
		);
		const closed = html.match(/<div[^>]*id="dc-vendors-panel-vendors"[^>]*>/)?.[0] ?? "";
		const open = html.match(/<div[^>]*id="dc-vendors-panel-add"[^>]*>/)?.[0] ?? "";
		expect(closed).toContain('role="tabpanel"');
		expect(closed).toContain("hidden");
		// An inline display would override the hidden attribute and show it anyway.
		expect(closed).toContain("display:none");
		expect(closed).toContain('aria-labelledby="dc-vendors-tab-vendors"');
		expect(html).toContain("vendor list");
		expect(open).not.toContain("hidden");
		expect(html).toContain("add form");
	});
});
