import { describe, expect, it } from "bun:test";
import { validateProductFields } from "../src/hooks/content";

function productWithFiles(downloadableFiles: unknown) {
	return {
		prices: { USD: { amount: 1200 } },
		sku: "DOWNLOAD-001",
		isDownloadable: true,
		downloadableFiles,
	} as Parameters<typeof validateProductFields>[0];
}

describe("downloadable product validation", () => {
	it("accepts one EmDash media source", () => {
		expect(() =>
			validateProductFields(productWithFiles([{ name: "Manual.pdf", mediaId: "media_123" }])),
		).not.toThrow();
	});

	it("accepts one external URL source", () => {
		expect(() =>
			validateProductFields(
				productWithFiles([{ name: "Manual.pdf", url: "https://files.example/manual.pdf" }]),
			),
		).not.toThrow();
	});

	it("rejects a file with a missing or blank name", () => {
		expect(() => validateProductFields(productWithFiles([{ mediaId: "media_123" }]))).toThrow(
			"downloadableFiles[0].name is required.",
		);
		expect(() =>
			validateProductFields(
				productWithFiles([{ name: "  ", url: "https://files.example/manual.pdf" }]),
			),
		).toThrow("downloadableFiles[0].name is required.");
	});

	it("rejects a file without either source", () => {
		expect(() => validateProductFields(productWithFiles([{ name: "Manual.pdf" }]))).toThrow(
			"downloadableFiles[0] must have exactly one of mediaId or url.",
		);
	});

	it("rejects a file with both sources", () => {
		expect(() =>
			validateProductFields(
				productWithFiles([
					{ name: "Manual.pdf", mediaId: "media_123", url: "https://files.example/manual.pdf" },
				]),
			),
		).toThrow("downloadableFiles[0] must have exactly one of mediaId or url.");
	});

	it("rejects a file with a blank source", () => {
		expect(() =>
			validateProductFields(productWithFiles([{ name: "Manual.pdf", mediaId: "  " }])),
		).toThrow("downloadableFiles[0] must have exactly one of mediaId or url.");
	});
});
