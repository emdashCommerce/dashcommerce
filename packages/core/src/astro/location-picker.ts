/**
 * Region and area pickers for a checkout form, fed by
 * `cart/shipping-regions`: the regions a shipping zone names in the chosen
 * country (Nairobi City in Kenya, say), with "Elsewhere" for the rest; and
 * the areas zones list there (Westlands), with "Somewhere else". The same
 * choices hosted checkout offers, for forms that collect the address
 * themselves, such as the embedded Stripe Elements checkout.
 *
 * Runs in the browser. Names come from the merchant and go in as option
 * text, never as markup.
 */

/**
 * An area as zones compare it (as `areaKey` in `shipping/areas`, which isn't
 * published with the storefront files): no accents, any case or spacing.
 */
function areaKey(value: string): string {
	return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

type RegionChoices = Record<
	string,
	{ label: string; regions: Array<{ code: string; name: string }> }
>;
type AreaChoices = Record<string, { country: string[]; regions: Record<string, string[]> }>;

const ELSEWHERE = "elsewhere";

export interface LocationPickerElements {
	/** Holds the ISO-2 code. */
	country: HTMLSelectElement;
	/** Shown when the country has named regions; hidden otherwise. */
	regionField: HTMLElement;
	regionLabel?: HTMLElement | null;
	region: HTMLSelectElement;
	/** Free-text region, shown when the region list isn't. */
	regionTextField?: HTMLElement | null;
	regionText?: HTMLInputElement | null;
	areaField: HTMLElement;
	area: HTMLSelectElement;
	/** The town field: shows the chosen area, read-only, while one is chosen. */
	city?: HTMLInputElement | null;
}

/** The page's text for the lists (storefront text keys `checkout.region*`, `checkout.area*`). */
export interface LocationPickerLabels {
	/** First choice in the region list; `{label}` is the country's word, such as county. */
	regionChoose: string;
	regionElsewhere: string;
	areaChoose: string;
	areaElsewhere: string;
}

const DEFAULT_LABELS: LocationPickerLabels = {
	regionChoose: "Choose your {label}",
	regionElsewhere: "Elsewhere",
	areaChoose: "Choose your area",
	areaElsewhere: "Somewhere else",
};

export interface LocationPicker {
	/** ISO-2 code, or "" before a country is chosen. */
	country(): string;
	/** The region code, a free-text region, or "" for elsewhere or none. */
	region(): string;
	/** The chosen area, or "" for somewhere else or none. */
	area(): string;
	/** Every visible list has a choice. */
	complete(): boolean;
	/**
	 * A saved region and area (a returning shopper's), selected once their
	 * lists exist unless the shopper has chosen already. In a country with no
	 * named regions the saved region goes in the free-text box.
	 */
	prefill(region?: string, area?: string): void;
}

/** Fill the lists, keep them in step with the country, and call `onChange` after each choice. */
export function mountLocationPicker(
	api: string,
	el: LocationPickerElements,
	options: {
		labels?: Partial<LocationPickerLabels>;
		onChange?: () => void;
	} = {},
): LocationPicker {
	const labels = { ...DEFAULT_LABELS };
	for (const [key, value] of Object.entries(options.labels ?? {})) {
		if (value) labels[key as keyof LocationPickerLabels] = value;
	}
	let regionChoices: RegionChoices = {};
	let areaChoices: AreaChoices = {};
	let loaded = false;
	/** A returning shopper's saved choices, applied once their options exist. */
	let pendingRegion = "";
	let pendingArea = "";
	/** The free-text box is required only while it is shown. */
	const textRequired = el.regionText?.required ?? false;

	const country = () => el.country.value.trim().toUpperCase();
	const regionAsked = () => !el.regionField.hidden;
	/** No region list, or one with a choice in it. */
	const regionDone = () => !regionAsked() || el.region.value !== "";
	const chosenRegion = () => {
		if (regionAsked()) return el.region.value === ELSEWHERE ? "" : el.region.value;
		return el.regionText?.value.trim() ?? "";
	};

	function areasHere(): string[] {
		const choice = areaChoices[country()];
		if (!choice) return [];
		const region = regionAsked() ? chosenRegion() : "";
		const list = [...(region ? (choice.regions[region] ?? []) : []), ...choice.country];
		const seen = new Set<string>();
		return list.filter((a) => {
			const key = areaKey(a);
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}

	function showAreas() {
		const areas = areasHere();
		const key = `${country()}|${chosenRegion()}`;
		el.areaField.hidden = areas.length === 0;
		el.area.required = areas.length > 0;
		if (el.area.dataset.key === key) {
			syncCity();
			return;
		}
		const previous = el.area.value;
		el.area.dataset.key = key;
		el.area.replaceChildren();
		if (areas.length === 0) {
			syncCity();
			return;
		}
		const prompt = new Option(labels.areaChoose, "", true, true);
		prompt.disabled = true;
		el.area.add(prompt);
		const wanted = previous || pendingArea;
		for (const a of areas) el.area.add(new Option(a, a, false, a === wanted));
		// A saved town that isn't listed here was typed after "Somewhere else".
		const elsewhere =
			!previous && pendingArea !== "" && regionDone() && !areas.includes(pendingArea);
		el.area.add(new Option(labels.areaElsewhere, ELSEWHERE, false, elsewhere));
		pendingArea = "";
		syncCity();
	}

	function showRegions() {
		const choice = regionChoices[country()];
		el.regionField.hidden = !choice;
		el.region.required = Boolean(choice);
		if (el.regionTextField) el.regionTextField.hidden = Boolean(choice);
		if (el.regionText) el.regionText.required = textRequired && !choice;
		if (choice && el.region.dataset.country === country()) {
			showAreas();
			return;
		}
		el.region.replaceChildren();
		if (!choice) {
			delete el.region.dataset.country;
			// No named regions here: a saved region is free text.
			if (pendingRegion && el.regionText && !el.regionText.value) {
				el.regionText.value = pendingRegion;
			}
			pendingRegion = "";
			showAreas();
			return;
		}
		el.region.dataset.country = country();
		if (el.regionLabel) el.regionLabel.textContent = choice.label;
		const prompt = new Option(
			labels.regionChoose.replace("{label}", choice.label.toLowerCase()),
			"",
			true,
			true,
		);
		prompt.disabled = true;
		el.region.add(prompt);
		for (const r of choice.regions) {
			el.region.add(new Option(r.name, r.code, false, r.code === pendingRegion));
		}
		el.region.add(new Option(labels.regionElsewhere, ELSEWHERE));
		// A saved region the list doesn't name is dropped: the shopper chooses.
		pendingRegion = "";
		showAreas();
	}

	const chosenArea = () =>
		el.areaField.hidden || el.area.value === ELSEWHERE ? "" : el.area.value;

	/**
	 * The chosen area is the town: rates are quoted for it, and the server
	 * stores it as the city. So the town field shows it and can't be changed;
	 * "Somewhere else" (or no area list) frees the field, cleared if it held
	 * an area. As on hosted checkout.
	 */
	function syncCity() {
		const city = el.city;
		if (!city) return;
		const area = chosenArea();
		if (area) {
			city.value = area;
			city.readOnly = true;
			city.dataset.fromArea = "1";
		} else if (city.dataset.fromArea === "1") {
			city.value = "";
			city.readOnly = false;
			city.dataset.fromArea = "";
		}
	}

	const changed = () => options.onChange?.();
	el.country.addEventListener("change", () => {
		showRegions();
		changed();
	});
	el.region.addEventListener("change", () => {
		showAreas();
		changed();
	});
	el.regionText?.addEventListener("change", changed);
	el.area.addEventListener("change", () => {
		syncCity();
		changed();
	});

	el.regionField.hidden = true;
	el.areaField.hidden = true;
	void (async () => {
		try {
			const res = await fetch(`${api}/cart/shipping-regions`, { credentials: "include" });
			if (!res.ok) return;
			const body = (await res.json()) as { countries?: RegionChoices; areas?: AreaChoices };
			regionChoices = body.countries ?? {};
			areaChoices = body.areas ?? {};
			loaded = true;
			showRegions();
			// Re-quote only where the lists apply: elsewhere the cart keeps
			// its location, and its chosen shipping option, as before.
			if (country() && (regionAsked() || !el.areaField.hidden)) changed();
		} catch {
			/* offline: the free-text region box stays, as before */
		}
	})();

	return {
		country,
		region: chosenRegion,
		area: chosenArea,
		complete: () =>
			Boolean(country()) && regionDone() && (el.areaField.hidden || el.area.value !== ""),
		prefill(region, area) {
			let applied = false;
			if (region && !el.region.value) {
				pendingRegion = region;
				delete el.region.dataset.country;
				applied = true;
			}
			if (area && !el.area.value) {
				pendingArea = area;
				delete el.area.dataset.key;
				applied = true;
			}
			if (!loaded || !applied) return;
			showRegions();
			if (regionAsked() || !el.areaField.hidden) changed();
		},
	};
}
