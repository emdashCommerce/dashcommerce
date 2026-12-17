import { describe, expect, test } from "bun:test";
import {
	parseHeroPanelAlign,
	parseHeroPanelStyle,
	parseHeroPanelWidth,
} from "../src/lib/hero-panel";

describe("parseHeroPanelStyle", () => {
	test("defaults to card when unset, empty, or unknown", () => {
		expect(parseHeroPanelStyle(undefined)).toBe("card");
		expect(parseHeroPanelStyle(null)).toBe("card");
		expect(parseHeroPanelStyle("")).toBe("card");
		expect(parseHeroPanelStyle("CARD")).toBe("card");
		expect(parseHeroPanelStyle("boxed")).toBe("card");
	});

	test("accepts none", () => {
		expect(parseHeroPanelStyle("none")).toBe("none");
	});
});

describe("parseHeroPanelWidth", () => {
	test("defaults to auto when unset, empty, or unknown", () => {
		expect(parseHeroPanelWidth(undefined)).toBe("auto");
		expect(parseHeroPanelWidth("")).toBe("auto");
		expect(parseHeroPanelWidth("medium")).toBe("auto");
	});

	test("accepts narrow, wide, full, and auto", () => {
		expect(parseHeroPanelWidth("auto")).toBe("auto");
		expect(parseHeroPanelWidth("narrow")).toBe("narrow");
		expect(parseHeroPanelWidth("wide")).toBe("wide");
		expect(parseHeroPanelWidth("full")).toBe("full");
	});
});

describe("parseHeroPanelAlign", () => {
	test("defaults to left when unset, empty, or unknown", () => {
		expect(parseHeroPanelAlign(undefined)).toBe("left");
		expect(parseHeroPanelAlign("")).toBe("left");
		expect(parseHeroPanelAlign("start")).toBe("left");
	});

	test("accepts center and right", () => {
		expect(parseHeroPanelAlign("center")).toBe("center");
		expect(parseHeroPanelAlign("right")).toBe("right");
		expect(parseHeroPanelAlign("left")).toBe("left");
	});
});
