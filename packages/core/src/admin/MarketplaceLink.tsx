/**
 * Quiet outbound link to the DashCommerce Marketplace. Admin screens use
 * this so a store can find skins and extensions without a banner.
 */

import type { CSSProperties, ReactNode } from "react";
import { Card } from "./kit";
import { T } from "./theme";

export const MARKETPLACE_HOME = "https://marketplace.dashcommerce.dev";
export const MARKETPLACE_SKINS = `${MARKETPLACE_HOME}/category/skins`;
export const MARKETPLACE_EXTENSIONS = `${MARKETPLACE_HOME}/category/extensions`;

const style: CSSProperties = {
	color: T.textMuted,
	fontSize: "0.9em",
};

export function MarketplaceLink({ href, children }: { href: string; children: ReactNode }) {
	return (
		<a href={href} target="_blank" rel="noopener noreferrer" style={style}>
			{children}
		</a>
	);
}

const headingLink: CSSProperties = {
	color: T.accent,
	fontWeight: 600,
	textDecoration: "none",
};

/**
 * Appearance → Skins call-out. A Card, not a banner: heading links to the
 * marketplace skins category, helper text says what a skin changes.
 */
export function GetMoreSkinsCallout() {
	return (
		<Card
			title={
				<a href={MARKETPLACE_SKINS} target="_blank" rel="noopener noreferrer" style={headingLink}>
					Get more skins
				</a>
			}
		>
			<p style={{ margin: 0, color: T.textMuted, fontSize: "0.9em" }}>
				Skins work like themes. Swap colours, type and styling details so the store and cart feel
				like yours.
			</p>
		</Card>
	);
}
