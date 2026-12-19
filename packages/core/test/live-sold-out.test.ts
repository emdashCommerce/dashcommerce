/**
 * "Sold out" on listing cards from live stock: which cards opt in, when a
 * `/stock` reply means sold out, and what the browser script changes.
 *
 * Core has no DOM in its tests, so the script runs against a small fake of
 * the few element features it uses: attributes and a badge that hides.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	isLiveSoldOut,
	type LiveStockRow,
	markLiveSoldOut,
	STOCK_ROUTE,
	stockCardId,
} from "../src/astro/live-sold-out";

class FakeBadge {
	hidden = true;
}

class FakeCard {
	attrs = new Map<string, string>();
	badge: FakeBadge | null;
	constructor(id: string, badge: FakeBadge | null = new FakeBadge()) {
		this.attrs.set("data-dc-stock-id", id);
		this.badge = badge;
	}
	getAttribute(name: string) {
		return this.attrs.get(name) ?? null;
	}
	setAttribute(name: string, value: string) {
		this.attrs.set(name, value);
	}
	querySelector(selector: string) {
		return selector === "[data-dc-sold-out-badge]" ? this.badge : null;
	}
	get soldOut() {
		return this.attrs.has("data-dc-sold-out");
	}
}

function page(cards: FakeCard[]) {
	return {
		querySelectorAll(selector: string) {
			return selector === "[data-dc-stock-id]" ? cards : [];
		},
	};
}

function replying(items: LiveStockRow[] | ((ids: string[]) => LiveStockRow[])) {
	const urls: string[] = [];
	const fetcher = async (url: string) => {
		urls.push(url);
		const ids = (new URL(url, "http://shop.test").searchParams.get("ids") ?? "").split(",");
		return {
			ok: true,
			json: async () => ({ items: typeof items === "function" ? items(ids) : items }),
		};
	};
	return { fetcher, urls };
}

const row = (productId: string, over: Partial<LiveStockRow> = {}): LiveStockRow => ({
	productId,
	tracked: true,
	onHand: 3,
	...over,
});

describe("stockCardId", () => {
	it("opts in tracked products the content field calls in stock", () => {
		expect(stockCardId({ id: "p1", data: { manage_stock: true, stock_quantity: 4 } })).toBe("p1");
		expect(stockCardId({ id: "p1", data: { manage_stock: 1, stock_quantity: 0 } })).toBe("p1");
		expect(stockCardId({ id: "p1", data: { manage_stock: "true", stock_quantity: "2" } })).toBe(
			"p1",
		);
	});

	it("uses the stored product id, not the entry's slug", () => {
		expect(
			stockCardId({
				id: "enamel-mug",
				data: { id: "01J9", manage_stock: true, stock_quantity: 3 },
			}),
		).toBe("01J9");
	});

	it("leaves out untracked products and ones the merchant marked out of stock", () => {
		expect(stockCardId({ id: "p1", data: {} })).toBeUndefined();
		expect(stockCardId({ id: "p1", data: { manage_stock: false, stock_quantity: 4 } })).toBe(
			undefined,
		);
		expect(stockCardId({ id: "p1", data: { manage_stock: true, stock_quantity: null } })).toBe(
			undefined,
		);
		expect(
			stockCardId({
				id: "p1",
				data: { manage_stock: true, stock_quantity: 0, stock_status: "outofstock" },
			}),
		).toBeUndefined();
	});

	it("leaves out products that allow backorders, which can still be ordered at 0", () => {
		const tracked = { manage_stock: true, stock_quantity: 0 };
		expect(stockCardId({ id: "p1", data: { ...tracked, backorders: "yes" } })).toBeUndefined();
		expect(stockCardId({ id: "p1", data: { ...tracked, backorders: "notify" } })).toBeUndefined();
		expect(stockCardId({ id: "p1", data: { ...tracked, backorders: "no" } })).toBe("p1");
		expect(stockCardId({ id: "p1", data: { ...tracked, backorders: null } })).toBe("p1");
	});
});

describe("isLiveSoldOut", () => {
	it("is sold out when a tracked product has nothing left", () => {
		expect(isLiveSoldOut(row("p1", { onHand: 0 }))).toBe(true);
		expect(isLiveSoldOut(row("p1", { onHand: -1 }))).toBe(true);
		expect(isLiveSoldOut(row("p1", { onHand: 2 }))).toBe(false);
	});

	it("ignores untracked products", () => {
		expect(isLiveSoldOut(row("p1", { tracked: false, onHand: 0 }))).toBe(false);
		expect(isLiveSoldOut(row("p1", { onHand: null }))).toBe(false);
	});

	it("needs every active variant at 0", () => {
		const v = (variantId: string, onHand: number | null) => ({ variantId, onHand });
		expect(isLiveSoldOut(row("p1", { variants: [v("a", 0), v("b", 0)] }))).toBe(true);
		expect(isLiveSoldOut(row("p1", { onHand: 0, variants: [v("a", 0), v("b", 1)] }))).toBe(false);
		// A variant that doesn't track stock never runs out.
		expect(isLiveSoldOut(row("p1", { variants: [v("a", 0), v("b", null)] }))).toBe(false);
	});

	it("is never sold out while an active variant doesn't track stock", () => {
		const v = (variantId: string, onHand: number) => ({ variantId, onHand });
		expect(isLiveSoldOut(row("p1", { variants: [v("a", 0)], untrackedVariants: 1 }))).toBe(false);
		// Every variant untracked: /stock lists none, so the product count
		// alone must not decide.
		expect(isLiveSoldOut(row("p1", { onHand: 0, untrackedVariants: 2 }))).toBe(false);
	});
});

describe("markLiveSoldOut", () => {
	it("reveals the badge on tracked cards with nothing left and leaves the rest", async () => {
		const out = new FakeCard("p1");
		const inStock = new FakeCard("p2");
		const untracked = new FakeCard("p3");
		const { fetcher, urls } = replying([
			row("p1", { onHand: 0 }),
			row("p2", { onHand: 5 }),
			row("p3", { tracked: false, onHand: null }),
		]);
		await markLiveSoldOut(page([out, inStock, untracked]), fetcher);

		expect(urls).toEqual([`${STOCK_ROUTE}?ids=p1,p2,p3`]);
		expect(out.soldOut).toBe(true);
		expect(out.badge?.hidden).toBe(false);
		expect(inStock.soldOut).toBe(false);
		expect(inStock.badge?.hidden).toBe(true);
		expect(untracked.soldOut).toBe(false);
		expect(untracked.badge?.hidden).toBe(true);
	});

	it("marks every card for the same product, and copes with a card without a badge", async () => {
		const a = new FakeCard("p1");
		const b = new FakeCard("p1", null);
		const { fetcher, urls } = replying([row("p1", { onHand: 0 })]);
		await markLiveSoldOut(page([a, b]), fetcher);
		expect(urls).toEqual([`${STOCK_ROUTE}?ids=p1`]);
		expect(a.badge?.hidden).toBe(false);
		expect(b.soldOut).toBe(true);
	});

	it("sends no request when no card opts in", async () => {
		const { fetcher, urls } = replying([]);
		await markLiveSoldOut(page([]), fetcher);
		expect(urls).toEqual([]);
	});

	it("asks 50 ids at a time on a big listing", async () => {
		const cards = Array.from({ length: 120 }, (_, i) => new FakeCard(`p${i}`));
		const { fetcher, urls } = replying((ids) => ids.map((id) => row(id, { onHand: 0 })));
		await markLiveSoldOut(page(cards), fetcher);
		expect(
			urls.map(
				(u) => (new URL(u, "http://shop.test").searchParams.get("ids") ?? "").split(",").length,
			),
		).toEqual([50, 50, 20]);
		expect(cards.every((c) => c.soldOut)).toBe(true);
	});

	it("encodes ids in the query", async () => {
		const { fetcher, urls } = replying([]);
		await markLiveSoldOut(page([new FakeCard("a b&c")]), fetcher);
		expect(urls).toEqual([`${STOCK_ROUTE}?ids=a%20b%26c`]);
	});

	it("changes nothing when the request fails or the server errors", async () => {
		const card = new FakeCard("p1");
		await markLiveSoldOut(page([card]), async () => {
			throw new Error("offline");
		});
		await markLiveSoldOut(page([card]), async () => ({
			ok: false,
			json: async () => ({ items: [row("p1", { onHand: 0 })] }),
		}));
		await markLiveSoldOut(page([card]), async () => ({
			ok: true,
			json: async () => {
				throw new SyntaxError("not JSON");
			},
		}));
		expect(card.soldOut).toBe(false);
		expect(card.badge?.hidden).toBe(true);
	});

	it("never hides a badge, so a merchant-set one stays", async () => {
		const merchantSet = new FakeCard("p1");
		merchantSet.badge = Object.assign(new FakeBadge(), { hidden: false });
		const { fetcher } = replying([row("p1", { onHand: 9 })]);
		await markLiveSoldOut(page([merchantSet]), fetcher);
		expect(merchantSet.badge.hidden).toBe(false);
	});
});

describe("listing cards", () => {
	const root = join(import.meta.dir, "..", "..");
	const read = (rel: string) => readFileSync(join(root, rel), "utf8");

	it("core ProductCard opts in and renders its badge hidden unless marked out of stock", () => {
		const card = read("core/src/astro/components/ProductCard.astro");
		expect(card).toContain("const stockId = stockCardId(product);");
		expect(card).toContain("data-dc-stock-id={stockId}");
		expect(card).toContain(
			'<p class="dc-product-card-badge" data-dc-sold-out-badge hidden={!outOfStock}>',
		);
		// The badge class sets display, which would beat the hidden attribute;
		// the slot is kept so revealing the badge doesn't shift the grid.
		expect(card).toContain(
			".dc-product-card-badge[hidden] { display: inline-block; visibility: hidden; }",
		);
		expect(card).toContain("{stockId && <LiveSoldOut />}");
	});

	it("the starter's home, shop, category and tag cards opt in the same way", () => {
		const pages: Array<[string, string, string]> = [
			["starter/src/pages/index.astro", "recentStockIds[i]", "c.isOut"],
			["starter/src/pages/shop/index.astro", "stockIds[i]", "c.isOut"],
			["starter/src/pages/category/[slug].astro", "stockId", "isOut"],
			["starter/src/pages/tag/[slug].astro", "stockId", "isOut"],
		];
		for (const [rel, stockId, isOut] of pages) {
			const src = read(rel);
			expect({ rel, ok: src.includes(`data-dc-stock-id={${stockId}}`) }).toEqual({ rel, ok: true });
			expect({ rel, ok: src.includes(`data-dc-sold-out-badge hidden={!${isOut}}`) }).toEqual({
				rel,
				ok: true,
			});
			expect({ rel, ok: src.includes('{t("product.soldOut", text)}') }).toEqual({ rel, ok: true });
			expect({ rel, ok: src.includes("<LiveSoldOut />") }).toEqual({ rel, ok: true });
			// The sandboxed edition has no core plugin, so no /stock route:
			// nothing opts in, so no script and no request.
			expect({ rel, ok: src.includes("SANDBOXED ? undefined : stockCardId(p)") }).toEqual({
				rel,
				ok: true,
			});
		}
	});

	it("the component loads the script, and core exports both for host pages", () => {
		const component = read("core/src/astro/components/LiveSoldOut.astro");
		expect(component).toContain('import { markLiveSoldOut } from "../live-sold-out";');
		// A skin that sets display on a starter badge can't show a hidden one.
		expect(component).toContain(
			"[data-dc-stock-id] [data-dc-sold-out-badge][hidden]:not(.dc-product-card-badge)",
		);
		expect(component).toContain("display: none !important;");
		const index = read("core/src/astro/index.ts");
		expect(index).toContain('export { stockCardId } from "./live-sold-out";');
		expect(index).toContain(
			'export { default as LiveSoldOut } from "./components/LiveSoldOut.astro";',
		);
	});
});
