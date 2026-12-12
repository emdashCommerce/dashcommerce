/**
 * The Counter sale page's own pieces: the notice that only this screen
 * saying Paid means paid, the product search prompt and the currency picker.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CurrencyChoice, PaidOnlyHere, noResultsMessage } from "../src/admin/pages/CounterSalePage";

describe("Counter sale: paid notice", () => {
	it("says a sale is paid only when this screen says Paid", () => {
		const html = renderToStaticMarkup(<PaidOnlyHere />);
		expect(html).toContain(
			"A sale is paid only when this screen says Paid — never because of a customer&#x27;s SMS or screenshot.",
		);
	});
});

describe("Counter sale: product search", () => {
	it("prompts to type before anything is typed", () => {
		expect(noResultsMessage("", "KES")).toBe("Type to find a product.");
		expect(noResultsMessage("  ", "KES")).toBe("Type to find a product.");
	});

	it("says nothing matches for a real search", () => {
		expect(noResultsMessage("mug", "KES")).toBe("No products priced in KES match.");
	});
});

describe("Counter sale: currency", () => {
	it("offers each currency the counter can sell in", () => {
		const html = renderToStaticMarkup(
			<CurrencyChoice currency="KES" currencies={["KES", "USD"]} locked={false} onChange={() => undefined} />,
		);
		expect(html).toContain("Currency");
		expect(html).toMatch(/<option value="KES"[^>]*selected=""[^>]*>KES<\/option>/);
		expect(html).toMatch(/<option value="USD"[^>]*>USD<\/option>/);
		expect(html).not.toContain("disabled");
	});

	it("is locked while products are in the sale", () => {
		const html = renderToStaticMarkup(
			<CurrencyChoice currency="KES" currencies={["KES", "USD"]} locked onChange={() => undefined} />,
		);
		expect(html).toContain("disabled");
		expect(html).toContain("Remove the products to sell in another currency.");
	});

	it("isn't shown with only one currency", () => {
		expect(
			renderToStaticMarkup(
				<CurrencyChoice currency="KES" currencies={["KES"]} locked={false} onChange={() => undefined} />,
			),
		).toBe("");
	});
});
