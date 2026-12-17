/**
 * "Live stock" section in the product editor. The Stock Quantity field is
 * the starting count; sales and restocks move a live count kept in plugin
 * storage. This shows that live count beside the field.
 */

import { useEffect, useState } from "react";
import { Loading, usePluginAPI } from "../kit";
import { T } from "../theme";

export interface LiveStockItem {
	productId: string;
	tracked: boolean;
	onHand: number | null;
	variants?: Array<{ variantId: string; sku?: string; onHand: number }>;
}

export function liveStockLines(item: LiveStockItem): string[] {
	if (!item.tracked && !item.variants?.length) return ["Stock is not tracked for this product."];
	const lines = item.onHand === null ? [] : [`${item.onHand} in stock now`];
	for (const v of item.variants ?? [])
		lines.push(`${v.sku || v.variantId}: ${v.onHand} in stock now`);
	return lines.length ? lines : ["No stock count set yet."];
}

export function LiveStockPanel({ entry }: { entry: { id: string } }) {
	const api = usePluginAPI();
	const [lines, setLines] = useState<string[] | null>(null);

	useEffect(() => {
		let live = true;
		api
			.get<{ items: LiveStockItem[] }>("stock", { ids: entry.id })
			.then((r) => {
				const item = r.items?.[0];
				if (live) setLines(item ? liveStockLines(item) : ["Save the product to see its stock."]);
			})
			.catch(() => live && setLines(["Couldn't load live stock."]));
		return () => {
			live = false;
		};
	}, [api, entry.id]);

	if (lines === null) return <Loading />;
	return (
		<div style={{ fontSize: "0.9em" }}>
			{lines.map((l) => (
				<p key={l} style={{ margin: "0 0 4px" }}>
					{l}
				</p>
			))}
			<p style={{ margin: 0, fontSize: "0.85em", color: T.textMuted }}>
				Orders and refunds change this count. Stock Quantity is the starting count.
			</p>
		</div>
	);
}
