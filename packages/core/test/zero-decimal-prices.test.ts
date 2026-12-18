/**
 * Prices in currencies without two decimals. Core stores a zero-decimal
 * amount (UGX, RWF, JPY…) as the whole value and a three-decimal one (KWD…)
 * in thousandths, so every place that shows a price divides by the
 * currency's own factor, never by 100.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { formatPrice } from "../../starter/src/lib/price";
import AddToCartIsland from "../src/astro/islands/AddToCartIsland";

// Intl puts a non-breaking space after the currency code.
const plain = (text: string | null) => text?.replace(/\u00a0/g, " ") ?? null;

const priced = (currency: string, basePriceMinor: number) =>
	plain(
		renderToString(
			createElement(AddToCartIsland, {
				productId: "p1",
				basePriceMinor,
				currency,
				locale: "en-US",
				showSelection: true,
			}),
		),
	);

describe("prices by the currency's own minor unit", () => {
	it("shows a zero-decimal price as its whole value", () => {
		expect(priced("UGX", 5000)).toContain("UGX 5,000");
		expect(plain(formatPrice({ UGX: { amount: 5000 } }, "UGX"))).toBe("UGX 5,000");
	});

	it("leaves two-decimal prices as they were", () => {
		expect(priced("KES", 174115)).toContain("KES 1,741.15");
		expect(plain(formatPrice({ KES: { amount: 174115 } }, "KES"))).toBe("KES 1,741.15");
	});

	it("shows a three-decimal price in thousandths", () => {
		expect(priced("KWD", 1500)).toContain("KWD 1.500");
		expect(plain(formatPrice({ KWD: { amount: 1500 } }, "KWD"))).toBe("KWD 1.500");
	});
});

describe("no price divided by a fixed 100", () => {
	const root = fileURLToPath(new URL("..", import.meta.url));
	const sources = (dir: string): string[] =>
		readdirSync(dir).flatMap((name) => {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) return sources(path);
			return /\.(ts|tsx|astro)$/.test(name) ? [path] : [];
		});
	const files = [
		...sources(join(root, "src/astro")),
		...sources(join(root, "src/admin")),
		...sources(join(root, "../starter/src")),
	];
	// Money divided by 100 to show it, or a major-unit amount times 100 to save it.
	const money =
		/(?:\b(?:amount|amountMinor|discountValue|revenue)|\(v as number\))\s*\/\s*100\b|\w*Major\b[^;\n]*\*\s*100\b|\?\? 0\)\s*\*\s*100\b/;
	// The orders filter's min/max total has no currency to take a factor from.
	const knownGaps = new Set(["src/admin/pages/OrdersPage.tsx"]);

	it("finds the storefront and admin sources", () => {
		expect(files.length).toBeGreaterThan(50);
	});

	it.each(
		files.map((file) => [relative(root, file), file]).filter(([name]) => !knownGaps.has(name)),
	)("%s", (_name, file) => {
		const lines = readFileSync(file, "utf8").split("\n");
		const hits = lines.filter((line) => money.test(line));
		expect(hits).toEqual([]);
	});
});
