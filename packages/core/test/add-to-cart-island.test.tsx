import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import AddToCartIsland from "../src/astro/islands/AddToCartIsland";

const DETAILS = fileURLToPath(
	new URL("../src/astro/components/ProductDetails.astro", import.meta.url),
);
const STARTER = fileURLToPath(
	new URL("../../starter/src/pages/shop/[slug].astro", import.meta.url),
);

const tee = {
	id: "var_m_black",
	sku: "TEE-M-BLACK",
	attributes: { Size: "M", Colour: "Black" },
	stockQuantity: 4,
	priceMinor: 2999,
	compareAtMinor: 3499,
	currency: "USD",
};

const soldOut = {
	id: "var_s_black",
	sku: "TEE-S-BLACK",
	attributes: { Size: "S", Colour: "Black" },
	stockQuantity: 0,
	priceMinor: 2999,
	currency: "USD",
};

describe("AddToCartIsland variant picker", () => {
	it("renders option selects and waits for a complete choice", () => {
		const html = renderToStaticMarkup(
			<AddToCartIsland
				productId="prod_tee"
				variants={[tee, soldOut]}
				attributeKeys={["Size", "Colour"]}
				showSelection
				basePriceMinor={2999}
				currency="USD"
			/>,
		);
		expect(html).toContain('aria-label="Size"');
		expect(html).toContain('aria-label="Colour"');
		expect(html).toContain("Pick Size");
		expect(html).toContain("Pick a variant");
		expect(html).toMatch(/<button type="button" disabled="">/);
		expect(html).toContain("S (out of stock)");
	});

	it("disables add-to-cart when the only matching variant is sold out", () => {
		const html = renderToStaticMarkup(
			<AddToCartIsland
				productId="prod_tee"
				variantId="var_s_black"
				variants={[soldOut]}
				showSelection
			/>,
		);
		expect(html).toContain("Sold out");
		expect(html).toContain("Out of stock");
		expect(html).toMatch(/<button type="button" disabled="">Sold out<\/button>/);
	});

	it("shows the selected variant price, sku and stock", () => {
		const html = renderToStaticMarkup(
			<AddToCartIsland
				productId="prod_tee"
				variantId="var_m_black"
				variants={[tee]}
				showSelection
				locale="en-US"
			/>,
		);
		expect(html).toContain("SKU TEE-M-BLACK");
		expect(html).toContain("4 in stock");
		expect(html).toContain("$29.99");
		expect(html).toContain("$34.99");
		expect(html).toContain('value="M"');
		expect(html).toContain('value="Black"');
		expect(html).not.toContain("Pick a variant");
	});
});

describe("variant picker wiring", () => {
	it("ProductDetails fetches variants when the host page does not pass any", () => {
		const src = readFileSync(DETAILS, "utf8");
		expect(src).toContain("fetchVariants={isVariable && variants.length === 0}");
		expect(src).toContain("showSelection={isVariable}");
		expect(src).toContain("priceMinor: v.prices[cc]?.amount ?? null");
	});

	it("the starter product page loads variants and passes them into ProductDetails", () => {
		const src = readFileSync(STARTER, "utf8");
		expect(src).toContain("/_emdash/api/plugins/dashcommerce/products/variants");
		expect(src).toContain("variants={variants}");
		expect(src).toContain("dashcommerce:variant-selected");
	});
});
