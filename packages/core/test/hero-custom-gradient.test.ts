/**
 * A hero slide still on a seeded gradient is untouched, so a skin may paint
 * its own hero colour; any other gradient is marked `hero-bg-custom` and shows.
 * The template's list must cover every gradient the seed can put on a slide.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("starter hero slides", () => {
	const page = read("../../starter/src/pages/index.astro");
	const listed = new Set(
		[...(page.match(/SEEDED_HERO_GRADIENTS = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(
			(m) => m[1],
		),
	);

	it("lists every gradient the seed gives a slide, the field default included", () => {
		const seed = JSON.parse(read("../../starter/.emdash/seed.json"));
		const slides = seed.content.hero_slides as { data: { bg_css?: string } }[];
		const field = seed.collections
			.find((c: { slug: string }) => c.slug === "hero_slides")
			.fields.find((f: { slug: string }) => f.slug === "bg_css");
		const seeded = [...slides.map((s) => s.data.bg_css), field.defaultValue].filter(Boolean);
		expect(seeded.length).toBeGreaterThan(1);
		for (const css of seeded) expect(listed.has(css)).toBe(true);
	});

	it("marks only gradient slides whose gradient was changed", () => {
		expect(page).toContain('slide.bgType === "gradient" && slide.bgCustom ? " hero-bg-custom" : ""');
		expect(page).toContain('bgCustom: isCustomGradient(String(e.data.bg_css ?? ""))');
	});
});
