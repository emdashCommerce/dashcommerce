/**
 * Admin dropdowns draw their own chevron with room before the border,
 * instead of the browser's arrow pressed against the edge.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Select } from "../src/admin/kit";

describe("admin Select", () => {
	it("uses its own chevron with room on the right", () => {
		const html = renderToStaticMarkup(
			<Select label="Group by" options={[{ value: "day", label: "Day" }]} />,
		);
		const style = html.match(/<select[^>]*style="([^"]*)"/)?.[1] ?? "";
		expect(style).toContain("appearance:none");
		expect(style).toContain("background-image:url(");
		expect(style).toContain("background-position:right 12px center");
		expect(style).toContain("padding:6px 32px 6px 10px");
	});
});
