/**
 * Read a skin zip (spec §4.4): `dashcommerce-skin.json` plus the CSS file it
 * names, at the top of the zip or inside one top-level folder. Other files
 * (preview.png, README.md) are ignored. Only the two files are inflated, and
 * only when their declared size is within the upload limits, so a zip bomb
 * cannot make the worker inflate more than a few dozen kilobytes.
 *
 * fflate is pure JavaScript: it runs on Workers and Node alike.
 */

import { unzipSync } from "fflate";
import { cssFileName, MAX_BYTES, MAX_MANIFEST_BYTES } from "./validate";

/** Largest skin zip accepted (manifest + CSS + preview image). */
export const MAX_ZIP_BYTES = 2 * 1024 * 1024;

const MANIFEST_FILE = "dashcommerce-skin.json";

export type SkinZipResult = { manifest: unknown; css: string } | { errors: string[] };

function decode(bytes: Uint8Array, what: string): string | { error: string } {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return { error: `${what} is not valid UTF-8` };
	}
}

export function readSkinZip(zip: Uint8Array): SkinZipResult {
	if (zip.byteLength > MAX_ZIP_BYTES) {
		return { errors: [`zip is ${(zip.byteLength / 1024).toFixed(0)} KB (limit 2 MB)`] };
	}
	// First pass: list entries without inflating anything.
	const names: Array<{ name: string; size: number }> = [];
	try {
		unzipSync(zip, {
			filter: (file) => {
				names.push({ name: file.name, size: file.originalSize });
				return false;
			},
		});
	} catch (err) {
		return {
			errors: [`not a readable zip file: ${err instanceof Error ? err.message : String(err)}`],
		};
	}
	const manifests = names.filter(
		(f) => f.name === MANIFEST_FILE || /^[^/]+\/dashcommerce-skin\.json$/.test(f.name),
	);
	if (manifests.length === 0) return { errors: [`zip has no ${MANIFEST_FILE}`] };
	if (manifests.length > 1) return { errors: [`zip has more than one ${MANIFEST_FILE}`] };
	const manifestEntry = manifests[0] as { name: string; size: number };
	if (manifestEntry.size > MAX_MANIFEST_BYTES) {
		return { errors: [`${MANIFEST_FILE} is over 16 KB`] };
	}
	const prefix = manifestEntry.name.slice(0, -MANIFEST_FILE.length);

	const manifestFiles = unzipSync(zip, { filter: (f) => f.name === manifestEntry.name });
	const manifestBytes = manifestFiles[manifestEntry.name];
	if (!manifestBytes || manifestBytes.byteLength > MAX_MANIFEST_BYTES) {
		return { errors: [`${MANIFEST_FILE} could not be read`] };
	}
	const manifestText = decode(manifestBytes, MANIFEST_FILE);
	if (typeof manifestText !== "string") return { errors: [manifestText.error] };
	let manifest: unknown;
	try {
		manifest = JSON.parse(manifestText);
	} catch (err) {
		return {
			errors: [`manifest is not valid JSON: ${err instanceof Error ? err.message : String(err)}`],
		};
	}

	const cssField =
		manifest && typeof manifest === "object" ? (manifest as { css?: unknown }).css : undefined;
	const file = cssFileName(cssField);
	if ("error" in file) return { errors: [file.error] };
	const cssName = `${prefix}${file.name}`;
	const cssEntry = names.find((f) => f.name === cssName);
	if (!cssEntry) return { errors: [`missing ${file.name}`] };
	if (cssEntry.size > MAX_BYTES) {
		return { errors: [`CSS is ${(cssEntry.size / 1024).toFixed(1)} KB (limit 40 KB)`] };
	}
	const cssFiles = unzipSync(zip, { filter: (f) => f.name === cssName });
	const cssBytes = cssFiles[cssName];
	if (!cssBytes || cssBytes.byteLength > MAX_BYTES) {
		return { errors: [`${file.name} could not be read`] };
	}
	const css = decode(cssBytes, file.name);
	if (typeof css !== "string") return { errors: [css.error] };
	return { manifest, css };
}
