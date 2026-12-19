/**
 * The county and area lists for checkout forms that collect the address
 * themselves (the starter's embedded Stripe Elements page), and the admin
 * "Ship to" line naming the region.
 *
 * Core has no DOM in its tests, so the picker runs against a small fake of
 * the few element features it uses: selects with options, fields that hide,
 * and a town input.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shipToLine } from "../src/admin/pages/OrderDetailPage";
import { type LocationPicker, mountLocationPicker } from "../src/astro/location-picker";

class FakeOption {
	disabled = false;
	constructor(
		public text: string,
		public value: string,
		_defaultSelected = false,
		public selected = false,
	) {}
}

type Listener = () => void;

class FakeSelect {
	options: FakeOption[] = [];
	hidden = false;
	required = false;
	dataset: Record<string, string> = {};
	private listeners: Listener[] = [];
	add(option: FakeOption) {
		if (option.selected) for (const o of this.options) o.selected = false;
		this.options.push(option);
	}
	replaceChildren() {
		this.options = [];
	}
	get value(): string {
		const chosen =
			this.options.findLast((o) => o.selected) ?? this.options.find((o) => !o.disabled);
		return chosen?.value ?? "";
	}
	set value(v: string) {
		for (const o of this.options) o.selected = o.value === v;
	}
	addEventListener(_type: string, fn: Listener) {
		this.listeners.push(fn);
	}
	/** The shopper picks `v`. */
	choose(v: string) {
		this.value = v;
		for (const fn of this.listeners) fn();
	}
	texts() {
		return this.options.map((o) => o.text);
	}
}

class FakeInput {
	value = "";
	required = false;
	readOnly = false;
	dataset: Record<string, string> = {};
	addEventListener() {}
}

class FakeField {
	hidden = false;
	textContent = "";
}

const REGIONS = {
	countries: {
		KE: {
			label: "County",
			regions: [
				{ code: "30", name: "Nairobi City" },
				{ code: "1", name: "Mombasa" },
			],
		},
	},
	areas: {
		KE: { country: ["Karen", "westlands "], regions: { "30": ["Westlands", "Kilimani"] } },
	},
};

const realFetch = globalThis.fetch;
const realOption = (globalThis as { Option?: unknown }).Option;
/** A response whose body is already read, so the picker's load settles in microtasks. */
const reply = (body: unknown) => ({ ok: true, json: async () => body });
let regionsResponse: () => Promise<ReturnType<typeof reply>>;

beforeEach(() => {
	(globalThis as { Option?: unknown }).Option = FakeOption;
	regionsResponse = async () => reply(REGIONS);
	globalThis.fetch = (async () => regionsResponse()) as unknown as typeof fetch;
});

afterEach(() => {
	globalThis.fetch = realFetch;
	(globalThis as { Option?: unknown }).Option = realOption;
});

/** Let the picker's load finish: a few timer turns, far more than its microtasks need. */
const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function setup(country = "KE") {
	const countrySelect = new FakeSelect();
	countrySelect.add(new FakeOption("Kenya", "KE", false, country === "KE"));
	countrySelect.add(new FakeOption("United States", "US", false, country === "US"));
	const el = {
		country: countrySelect,
		regionField: new FakeField(),
		regionLabel: new FakeField(),
		region: new FakeSelect(),
		regionTextField: new FakeField(),
		regionText: new FakeInput(),
		areaField: new FakeField(),
		area: new FakeSelect(),
		city: new FakeInput(),
	};
	el.regionText.required = true;
	let changes = 0;
	const picker: LocationPicker = mountLocationPicker(
		"/api",
		el as unknown as Parameters<typeof mountLocationPicker>[1],
		{
			labels: {
				regionChoose: "Pick your {label}",
				regionElsewhere: "Anywhere else",
				areaChoose: "Pick your area",
				areaElsewhere: "Not listed",
			},
			onChange: () => {
				changes += 1;
			},
		},
	);
	return { el, picker, changes: () => changes };
}

describe("the location picker", () => {
	it("lists the counties a zone names, in the page's words, once they load", async () => {
		const { el, picker, changes } = setup();
		expect(el.regionField.hidden).toBe(true);
		await settle();
		expect(el.regionField.hidden).toBe(false);
		expect(el.regionLabel.textContent).toBe("County");
		expect(el.region.texts()).toEqual([
			"Pick your county",
			"Nairobi City",
			"Mombasa",
			"Anywhere else",
		]);
		expect(el.region.required).toBe(true);
		// The free-text box hides, and stops being required while hidden.
		expect(el.regionTextField.hidden).toBe(true);
		expect(el.regionText.required).toBe(false);
		expect(picker.complete()).toBe(false);
		expect(changes()).toBe(1);
	});

	it("lists the county's areas and the country-wide ones, once each", async () => {
		const { el, picker } = setup();
		await settle();
		el.region.choose("30");
		expect(el.areaField.hidden).toBe(false);
		expect(el.area.texts()).toEqual([
			"Pick your area",
			"Westlands",
			"Kilimani",
			"Karen",
			"Not listed",
		]);
		expect(picker.complete()).toBe(false);
		el.area.choose("Westlands");
		expect(picker.region()).toBe("30");
		expect(picker.area()).toBe("Westlands");
		expect(picker.complete()).toBe(true);
	});

	it("makes the chosen area the town, and frees the town for somewhere else", async () => {
		const { el, picker } = setup();
		await settle();
		el.region.choose("30");
		el.area.choose("Kilimani");
		expect(el.city.value).toBe("Kilimani");
		expect(el.city.readOnly).toBe(true);
		el.area.choose("elsewhere");
		expect(picker.area()).toBe("");
		expect(el.city.value).toBe("");
		expect(el.city.readOnly).toBe(false);
		el.city.value = "Ruaka";
		el.area.choose("elsewhere");
		expect(el.city.value).toBe("Ruaka");
	});

	it("sends no region for elsewhere, and offers only the country-wide areas", async () => {
		const { el, picker } = setup();
		await settle();
		el.region.choose("elsewhere");
		expect(picker.region()).toBe("");
		expect(el.area.texts()).toEqual(["Pick your area", "Karen", "westlands ", "Not listed"]);
	});

	it("keeps the free-text region, still required, where no zone names regions", async () => {
		const { el, picker } = setup("US");
		await settle();
		expect(el.regionField.hidden).toBe(true);
		expect(el.areaField.hidden).toBe(true);
		expect(el.regionTextField.hidden).toBe(false);
		expect(el.regionText.required).toBe(true);
		el.regionText.value = " CA ";
		expect(picker.region()).toBe("CA");
		expect(picker.complete()).toBe(true);
	});

	it("follows a change of country", async () => {
		const { el, picker, changes } = setup();
		await settle();
		el.region.choose("30");
		el.area.choose("Westlands");
		el.country.choose("US");
		expect(el.regionField.hidden).toBe(true);
		expect(el.areaField.hidden).toBe(true);
		expect(picker.area()).toBe("");
		expect(el.city.readOnly).toBe(false);
		expect(changes()).toBe(4);
	});

	it("selects a returning shopper's saved county and area once the lists load", async () => {
		const { el, picker } = setup();
		picker.prefill("30", "Westlands");
		await settle();
		expect(el.region.value).toBe("30");
		expect(el.area.value).toBe("Westlands");
		expect(el.city.value).toBe("Westlands");
		expect(picker.complete()).toBe(true);
	});

	it("selects a saved county that arrives after the lists, but never over a choice", async () => {
		const { el, picker } = setup();
		await settle();
		picker.prefill("1");
		expect(el.region.value).toBe("1");
		picker.prefill("30", "Westlands");
		expect(el.region.value).toBe("1");
	});

	it("doesn't re-quote on load where no list applies, so the cart keeps its option", async () => {
		const { changes } = setup("US");
		await settle();
		expect(changes()).toBe(0);
	});

	it("re-quotes when a signed-in shopper's saved county arrives after the lists", async () => {
		const { picker, changes } = setup();
		await settle();
		expect(changes()).toBe(1);
		picker.prefill("30", "Westlands");
		expect(picker.complete()).toBe(true);
		expect(changes()).toBe(2);
		picker.prefill("30", "Westlands");
		expect(changes()).toBe(2);
	});

	it("chooses somewhere else for a saved town that isn't a listed area", async () => {
		const { el, picker } = setup();
		el.city.value = "Ruaka";
		picker.prefill("30", "Ruaka");
		await settle();
		expect(el.area.value).toBe("elsewhere");
		expect(picker.area()).toBe("");
		expect(el.city.value).toBe("Ruaka");
		expect(el.city.readOnly).toBe(false);
		expect(picker.complete()).toBe(true);
	});

	it("forgets a saved town that isn't a listed area", async () => {
		const { el, picker } = setup();
		picker.prefill(undefined, "Kilimani");
		await settle();
		// Kilimani is listed only under Nairobi City, which isn't chosen yet.
		expect(el.area.value).toBe("");
		el.region.choose("30");
		expect(el.area.value).toBe("");
		expect(picker.complete()).toBe(false);
	});

	it("puts a saved region in the text box where no zone names regions", async () => {
		const { el, picker } = setup("US");
		picker.prefill("CA");
		await settle();
		expect(el.regionText.value).toBe("CA");
		expect(picker.region()).toBe("CA");
	});

	it("leaves the form as it was when the lists can't load", async () => {
		regionsResponse = async () => {
			throw new TypeError("offline");
		};
		const { el, picker, changes } = setup();
		await settle();
		expect(el.regionField.hidden).toBe(true);
		expect(el.areaField.hidden).toBe(true);
		expect(el.regionTextField.hidden).toBe(false);
		expect(el.regionText.required).toBe(true);
		expect(changes()).toBe(0);
		el.regionText.value = "Nairobi";
		expect(picker.region()).toBe("Nairobi");
	});

	it("puts merchant names in as option text", async () => {
		regionsResponse = async () =>
			reply({
				countries: { KE: { label: "County", regions: [{ code: "30", name: "<b>Nairobi</b>" }] } },
				areas: {},
			});
		const { el } = setup();
		await settle();
		expect(el.region.options[1]).toBeInstanceOf(FakeOption);
		expect(el.region.texts()[1]).toBe("<b>Nairobi</b>");
	});
});

describe("the embedded checkout page", () => {
	const root = join(import.meta.dir, "..", "..");
	const page = readFileSync(join(root, "starter/src/pages/checkout.astro"), "utf8");
	const corePackage = JSON.parse(readFileSync(join(root, "core/package.json"), "utf8")) as {
		exports: Record<string, unknown>;
	};

	it("mounts the picker with the storefront text keys and re-quotes on each choice", () => {
		expect(corePackage.exports["./astro/location-picker"]).toBe("./src/astro/location-picker.ts");
		expect(page).toContain('from "@dashcommerce/core/astro/location-picker"');
		for (const key of ["regionChoose", "regionElsewhere", "areaChoose", "areaElsewhere"]) {
			expect(page).toContain(`t("checkout.${key}", text)`);
		}
		expect(page).toContain("cart/shipping-location");
		expect(page).toContain(".co-label[hidden] { display: none; }");
	});

	it("sends the area to the quote only while the list shows, and to the order only when chosen", () => {
		// "Somewhere else" would otherwise replace the typed town with nothing.
		expect(page).toContain("...(areaField.hidden ? {} : { area: picker.area() })");
		expect(page).toContain("...(picker?.area() ? { area: picker.area() } : {})");
		expect(page).not.toMatch(/area: picker\.area\(\),/);
	});

	it("restores a returning shopper's saved country", () => {
		expect(page).toContain('setCountry("country", s.country)');
		expect(page).toContain('setCountry("bCountry", b.country)');
		expect(page).toContain('setCountry("country", a.country)');
		expect(page).not.toContain('setVal("country"');
	});
});

describe("the admin Ship to line", () => {
	const order = { line1: "1 Moi Avenue", city: "Westlands", country: "KE" };

	it("names the region", () => {
		expect(shipToLine({ ...order, region: "30" })).toBe(
			"1 Moi Avenue, Westlands, Nairobi City, KE",
		);
	});

	it("shows a region the tables don't know as stored, and leaves out none", () => {
		expect(shipToLine({ ...order, region: "Upper Hill" })).toBe(
			"1 Moi Avenue, Westlands, Upper Hill, KE",
		);
		expect(shipToLine({ ...order, region: "" })).toBe("1 Moi Avenue, Westlands, KE");
	});

	it("has no line without a street or town", () => {
		expect(shipToLine({ line1: "", city: "", region: "30", country: "KE" })).toBeNull();
	});
});
