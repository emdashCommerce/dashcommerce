#!/usr/bin/env node
/**
 * Run `astro build`, retrying when Astro fails to download a Google Font
 * (CannotFetchFontFile / fonts.gstatic.com). That fetch is flaky on CI and
 * is unrelated to the rest of the bundle.
 */

import { spawn } from "node:child_process";
import { join } from "node:path";

const MAX_ATTEMPTS = 3;
const FONT_FLAKE = /CannotFetchFontFile|fetching the font file from/;

function runAstroBuild() {
	return new Promise((resolve) => {
		const binDirs = [
			join(process.cwd(), "node_modules", ".bin"),
			join(process.cwd(), "..", "..", "node_modules", ".bin"),
		];
		const child = spawn("astro", ["build", ...process.argv.slice(2)], {
			env: {
				...process.env,
				PATH: `${binDirs.join(":")}${process.env.PATH ? `:${process.env.PATH}` : ""}`,
			},
		});
		let out = "";
		child.stdout.on("data", (chunk) => {
			out += chunk;
			process.stdout.write(chunk);
		});
		child.stderr.on("data", (chunk) => {
			out += chunk;
			process.stderr.write(chunk);
		});
		child.on("error", (err) => {
			console.error(`[astro-build] failed to start astro: ${err.message}`);
			resolve({ code: 1, out });
		});
		child.on("close", (code) => resolve({ code: code ?? 1, out }));
	});
}

for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
	const { code, out } = await runAstroBuild();
	if (code === 0) process.exit(0);
	if (!FONT_FLAKE.test(out) || attempt === MAX_ATTEMPTS) process.exit(code);
	const delayMs = 2000 * attempt;
	console.warn(
		`[astro-build] Google Fonts fetch failed (attempt ${attempt}/${MAX_ATTEMPTS}); retrying in ${delayMs}ms`,
	);
	await new Promise((resolve) => setTimeout(resolve, delayMs));
}
