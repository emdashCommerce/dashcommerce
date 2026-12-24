/**
 * Quiet outbound link to the DashCommerce Marketplace. Admin screens use
 * this so a store can find skins and extensions without a banner.
 */

import type { CSSProperties, ReactNode } from "react";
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
