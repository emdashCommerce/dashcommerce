/**
 * Admin Appearance and Settings expose one muted link each to the
 * DashCommerce Marketplace, so an installed store can find skins and
 * extensions without a banner.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
	GetMoreSkinsCallout,
	MARKETPLACE_EXTENSIONS,
	MARKETPLACE_HOME,
	MARKETPLACE_SKINS,
	MarketplaceLink,
} from "../src/admin/MarketplaceLink";
import { GroupBody } from "../src/admin/pages/SettingsPage";

const saved = {
	_secrets: {},
	_providers: [],
} as unknown as Parameters<typeof GroupBody>[0]["saved"];

describe("marketplace discovery links", () => {
	it("opens in a new tab with noopener noreferrer", () => {
		const html = renderToStaticMarkup(
			<MarketplaceLink href={MARKETPLACE_SKINS}>More skins</MarketplaceLink>,
		);
		expect(html).toContain(`href="${MARKETPLACE_SKINS}"`);
		expect(html).toContain('target="_blank"');
		expect(html).toContain('rel="noopener noreferrer"');
	});

	it("Appearance Skins has a Get more skins call-out to the marketplace", () => {
		const html = renderToStaticMarkup(<GetMoreSkinsCallout />);
		expect(html).toContain(`href="${MARKETPLACE_SKINS}"`);
		expect(html).toContain('target="_blank"');
		expect(html).toContain('rel="noopener noreferrer"');
		expect(html).toContain("Get more skins");
		expect(html).toContain("Skins work like themes");
		expect(html).toContain("store and cart");
		expect(MARKETPLACE_SKINS).toBe("https://marketplace.dashcommerce.dev/category/skins");

		const src = readFileSync(
			fileURLToPath(new URL("../src/admin/pages/AppearancePage.tsx", import.meta.url)),
			"utf8",
		);
		expect(src).toContain("<GetMoreSkinsCallout");
		expect(src).not.toContain("More skins on the DashCommerce Marketplace");
	});

	it("Settings Extensions points at the marketplace extensions category", () => {
		const html = renderToStaticMarkup(
			<GroupBody
				group="extensions"
				saved={saved}
				draft={{}}
				errors={{}}
				enabledCurrencies={[]}
				connectEnabled={false}
				stripeActive
				setField={() => {}}
				disabled={false}
			/>,
		);
		expect(html).toContain(`href="${MARKETPLACE_EXTENSIONS}"`);
		expect(html).toContain('target="_blank"');
		expect(html).toContain('rel="noopener noreferrer"');
		expect(html).toContain("Browse extensions");
		expect(MARKETPLACE_EXTENSIONS).toBe("https://marketplace.dashcommerce.dev/category/extensions");
	});

	it("the root README points at the marketplace home", () => {
		const readme = readFileSync(
			fileURLToPath(new URL("../../../README.md", import.meta.url)),
			"utf8",
		);
		expect(readme).toContain(`](${MARKETPLACE_HOME})`);
		expect(readme).toContain("Skins, templates, and extensions");
	});
});
