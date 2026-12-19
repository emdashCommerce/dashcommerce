/**
 * "Sold out" on listing cards from live stock.
 *
 * A card's sold-out badge follows the product's `stock_status` content
 * field, which nothing changes when live stock (plugin storage) runs out.
 * Cards for tracked products opt in with `data-dc-stock-id` and render
 * their badge `hidden` with `data-dc-sold-out-badge`; after the page loads,
 * `markLiveSoldOut` asks the public `/stock` route about every such card at
 * once (50 ids a request, the route's cap) and reveals the badge on each
 * tracked product with nothing left. It only ever adds the badge: a card
 * the merchant marked out of stock keeps its badge, and an untracked
 * product or a failed request leaves cards as they are.
 *
 * `stockCardId` runs on the server when the card renders; the rest runs in
 * the browser, loaded once per page by `components/LiveSoldOut.astro`.
 */

export const STOCK_ROUTE = "/_emdash/api/plugins/dashcommerce/stock";
/** The most ids `/stock` answers for in one request. */
export const STOCK_IDS_PER_REQUEST = 50;

export interface LiveStockRow {
	productId: string;
	tracked: boolean;
	onHand: number | null;
	/** Active variants that track stock. */
	variants?: Array<{ variantId: string; onHand: number | null }>;
	/** How many active variants don't track stock; absent when none. */
	untrackedVariants?: number;
}

/**
 * The id a listing card opts in with: the product's content id when it
 * tracks stock and isn't already marked out of stock, so pages with no
 * tracked products send no request. A product that allows backorders can
 * still be ordered at 0, so it doesn't opt in. Reads the content field
 * slugs the way `normalizeProductFields` does.
 */
export function stockCardId(product: {
	id: string;
	data: {
		id?: unknown;
		stock_status?: unknown;
		manage_stock?: unknown;
		stock_quantity?: unknown;
		backorders?: unknown;
	};
}): string | undefined {
	const d = product.data;
	if (d.stock_status === "outofstock") return undefined;
	if (d.backorders !== undefined && d.backorders !== null && d.backorders !== "no") {
		return undefined;
	}
	const manage = d.manage_stock;
	const managed =
		typeof manage === "string"
			? manage === "1" || manage.toLowerCase() === "true"
			: Boolean(manage);
	const quantity = d.stock_quantity;
	const counted = quantity !== undefined && quantity !== null && quantity !== "";
	if (!managed || !counted) return undefined;
	// An EmDash entry's own id is its slug; the stock route, like the product
	// page's add-to-cart, looks products up by the stored id in `data.id`.
	return typeof d.id === "string" && d.id ? d.id : product.id;
}

/**
 * Tracked and nothing left; with variants, every active variant at 0. An
 * active variant that doesn't track stock is never sold out, so one is
 * enough to keep the product in stock.
 */
export function isLiveSoldOut(row: LiveStockRow): boolean {
	if (!row.tracked) return false;
	if ((row.untrackedVariants ?? 0) > 0) return false;
	if (row.variants && row.variants.length > 0) {
		return row.variants.every((v) => v.onHand !== null && v.onHand <= 0);
	}
	return row.onHand !== null && row.onHand <= 0;
}

type Fetcher = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

interface CardRoot {
	querySelectorAll(selector: string): ArrayLike<CardElement>;
}

interface CardElement {
	getAttribute(name: string): string | null;
	setAttribute(name: string, value: string): void;
	querySelector(selector: string): { hidden: boolean } | null;
}

/** Reveals "Sold out" on opted-in cards whose live stock has run out. */
export async function markLiveSoldOut(
	root: CardRoot = document as unknown as CardRoot,
	fetcher: Fetcher = (url) => fetch(url),
): Promise<void> {
	const cards = new Map<string, CardElement[]>();
	for (const card of Array.from(root.querySelectorAll("[data-dc-stock-id]"))) {
		const id = card.getAttribute("data-dc-stock-id");
		if (!id) continue;
		const list = cards.get(id);
		if (list) list.push(card);
		else cards.set(id, [card]);
	}
	const ids = Array.from(cards.keys());
	const batches: string[][] = [];
	for (let i = 0; i < ids.length; i += STOCK_IDS_PER_REQUEST) {
		batches.push(ids.slice(i, i + STOCK_IDS_PER_REQUEST));
	}

	await Promise.all(
		batches.map(async (batch) => {
			try {
				const res = await fetcher(
					`${STOCK_ROUTE}?ids=${batch.map((id) => encodeURIComponent(id)).join(",")}`,
				);
				if (!res.ok) return;
				const body = (await res.json()) as { items?: LiveStockRow[] } | null;
				for (const row of body?.items ?? []) {
					if (!isLiveSoldOut(row)) continue;
					for (const card of cards.get(row.productId) ?? []) {
						card.setAttribute("data-dc-sold-out", "");
						const badge = card.querySelector("[data-dc-sold-out-badge]");
						if (badge) badge.hidden = false;
					}
				}
			} catch {
				// Cards keep what the content field says.
			}
		}),
	);
}
