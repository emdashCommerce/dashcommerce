import { describe, expect, it } from "bun:test";
import {
	STOREFRONT_TEXT_TABS,
	layOutStorefrontText,
} from "../src/admin/pages/storefront-text-tabs";
import { STOREFRONT_TEXT_KEYS } from "../src/astro/storefront-text";

describe("storefront text tabs", () => {
	const tabs = layOutStorefrontText();
	const placed = tabs.flatMap((t) => t.sections.flatMap((s) => s.entries.map((e) => e.key)));

	it("places every key once, with nothing left in Other", () => {
		expect(tabs.map((t) => t.id)).not.toContain("other");
		expect(placed.length).toBe(STOREFRONT_TEXT_KEYS.size);
		expect(new Set(placed)).toEqual(new Set(STOREFRONT_TEXT_KEYS));
	});

	it("lists only real keys, each in one section", () => {
		const listed = STOREFRONT_TEXT_TABS.flatMap((t) => t.sections.flatMap((s) => s.keys ?? []));
		expect(listed.filter((k) => !STOREFRONT_TEXT_KEYS.has(k))).toEqual([]);
		expect(new Set(listed).size).toBe(listed.length);
	});

	it("has no empty sections", () => {
		const empty = STOREFRONT_TEXT_TABS.flatMap((t) =>
			t.sections
				.filter((s) => !tabs.find((x) => x.id === t.id)?.sections.some((x) => x.title === s.title))
				.map((s) => `${t.id}/${s.title}`),
		);
		expect(empty).toEqual([]);
	});

	it("puts the order emails together, one section per email", () => {
		const emails = tabs.find((t) => t.id === "order-emails");
		expect(emails?.sections.map((s) => s.title)).toEqual([
			"Every email",
			"Order receipt",
			"Abandoned cart",
			"Refund",
			"Failed payment",
			"Subscription renewal",
			"Subscription started",
			"Subscription link",
			"Review request",
			"Counter payment link",
		]);
		const receipt = emails?.sections.find((s) => s.title === "Order receipt");
		expect(receipt?.entries.every((e) => e.key.startsWith("email.receipt."))).toBe(true);
		const started = emails?.sections.find((s) => s.title === "Subscription started");
		expect(started?.entries.map((e) => e.key)).toContain("email.subscriptionStarted.manage");
		const link = emails?.sections.find((s) => s.title === "Subscription link");
		expect(link?.entries.map((e) => e.key)).toContain("email.subscriptionLink.button");
	});

	it("shows a key it does not know about under Other", () => {
		const out = layOutStorefrontText(
			[
				{
					id: "g",
					title: "G",
					description: "",
					keys: [{ key: "zzz.new", label: "New", default: "x" }],
				},
			],
			STOREFRONT_TEXT_TABS,
		);
		expect(out.at(-1)?.id).toBe("other");
		expect(out.at(-1)?.sections[0]?.entries.map((e) => e.key)).toEqual(["zzz.new"]);
	});
});
