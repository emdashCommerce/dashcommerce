/**
 * Storefront text saves and discards one tab at a time: edits waiting on
 * other tabs are neither written nor thrown away.
 */

import { describe, expect, it } from "bun:test";
import { takeKeys, unsavedKeys } from "../src/admin/pages/storefront-text-tabs";

const saved = { "cart.title": "Basket", "footer.note": "Old" };
const draft = { "cart.title": "Bag", "footer.note": "New", "cart.empty": "Nothing here" };
const cartKeys = ["cart.title", "cart.empty"];

describe("storefront text per-tab save", () => {
	it("saves only the open tab's keys over what is saved", () => {
		expect(takeKeys(saved, draft, cartKeys)).toEqual({
			"cart.title": "Bag",
			"cart.empty": "Nothing here",
			"footer.note": "Old",
		});
	});

	it("drops a key the tab reset to its default", () => {
		expect(takeKeys(saved, {}, cartKeys)).toEqual({ "footer.note": "Old" });
	});

	it("discards only the open tab's edits", () => {
		expect(takeKeys(draft, saved, cartKeys)).toEqual({
			"cart.title": "Basket",
			"footer.note": "New",
		});
	});

	it("lists a tab's unsaved keys", () => {
		expect(unsavedKeys(saved, draft, cartKeys)).toEqual(["cart.title", "cart.empty"]);
		expect(unsavedKeys(saved, draft, ["footer.note"])).toEqual(["footer.note"]);
		expect(unsavedKeys(saved, saved, cartKeys)).toEqual([]);
	});
});
