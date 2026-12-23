/** How a line's variant options (size, colour) are written out for people. */

/** `{ Size: "M", Colour: "Black" }` as "Size: M, Colour: Black"; empty when there are none. */
export function optionsText(attributes: Record<string, string> | undefined): string {
	return Object.entries(attributes ?? {})
		.map(([name, value]) => `${name}: ${value}`)
		.join(", ");
}

/** An item's name followed by its options in brackets: "Logo tee (Size: M)". */
export function nameWithOptions(item: {
	name: string;
	attributes?: Record<string, string>;
}): string {
	const options = optionsText(item.attributes);
	return options ? `${item.name} (${options})` : item.name;
}
