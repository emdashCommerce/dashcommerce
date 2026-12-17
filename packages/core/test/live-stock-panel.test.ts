import { describe, expect, it } from "bun:test";
import { contentEditorPanels } from "../src/admin/entry";
import { liveStockLines } from "../src/admin/panels/LiveStockPanel";

// The product field holds the starting stock; sales move a live count kept
// apart from it. The editor panel shows the live count.
describe("live stock panel", () => {
	it("shows the live count for a tracked product", () => {
		expect(liveStockLines({ productId: "p1", tracked: true, onHand: 19 })).toEqual([
			"19 in stock now",
		]);
	});

	it("lists each variant's live count", () => {
		expect(
			liveStockLines({
				productId: "p1",
				tracked: true,
				onHand: null,
				variants: [
					{ variantId: "v-red", sku: "TEE-RED", onHand: 3 },
					{ variantId: "v-blue", sku: "TEE-BLUE", onHand: 0 },
				],
			}),
		).toEqual(["TEE-RED: 3 in stock now", "TEE-BLUE: 0 in stock now"]);
	});

	it("says when stock is not tracked", () => {
		expect(liveStockLines({ productId: "p1", tracked: false, onHand: null })).toEqual([
			"Stock is not tracked for this product.",
		]);
	});

	it("is offered to EmDash for the products collection only", () => {
		const panel = contentEditorPanels.find((p) => p.id === "live-stock");
		expect(panel?.collections).toEqual(["products"]);
	});
});
