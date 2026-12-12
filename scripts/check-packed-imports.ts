/**
 * Fail if a published file's relative import points at something that is
 * not in that package's npm tarball.
 *
 * `@dashcommerce/core` ships `src/astro` as source (Astro cannot compile
 * it during our tsdown build). A relative import from those files into
 * unshipped `src/` modules — `SubscriptionPortalIsland` →
 * `src/subscriptions/interval-label` — is invisible to typecheck and the
 * in-repo starter, and only blows up for npm consumers.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
	dirname as posixDirname,
	extname as posixExtname,
	normalize as posixNormalize,
	join as posixPathJoin,
} from "node:path/posix";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

const CODE_FILE = /\.(?:[cm]?[jt]sx?|astro|d\.ts)$/;
const BARE_OR_VIRTUAL = /^(?:\0|node:|data:|https?:|npm:)/;
const RELATIVE_IMPORT =
	/\b(?:import|export)(?:\s+type)?\s*(?:[\w*\s{},$]*\s+from\s+)?["'](\.[^"']+)["']|\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g;

const SOURCE_EXTENSIONS = [
	"",
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
	".astro",
	".json",
	".css",
	".d.ts",
] as const;

const INDEX_FILES = [
	"index.ts",
	"index.tsx",
	"index.mts",
	"index.cts",
	"index.js",
	"index.jsx",
	"index.mjs",
	"index.cjs",
	"index.astro",
	"index.json",
	"index.d.ts",
] as const;

export interface PackedImportFailure {
	packageName: string;
	file: string;
	specifier: string;
}

export interface PackagePack {
	dir: string;
	name: string;
	files: Set<string>;
}

function posixJoin(from: string, specifier: string): string {
	const stripped = specifier.replace(/[?#].*$/, "");
	return posixNormalize(posixPathJoin(posixDirname(from), stripped));
}

/** Paths npm would put in the tarball, relative to the package root. */
export function resolveAgainstPacked(
	fromFile: string,
	specifier: string,
	packed: Set<string>,
): string | null {
	const base = posixJoin(fromFile, specifier);
	const candidates = new Set<string>([base]);
	const ext = posixExtname(base);

	for (const extra of SOURCE_EXTENSIONS) {
		if (extra) candidates.add(base + extra);
	}
	for (const index of INDEX_FILES) {
		candidates.add(posixPathJoin(base, index));
	}

	if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
		const noExt = base.slice(0, -ext.length);
		candidates.add(`${noExt}.ts`);
		candidates.add(`${noExt}.tsx`);
		candidates.add(`${noExt}.mts`);
		candidates.add(`${noExt}.cts`);
		candidates.add(`${noExt}.d.ts`);
	}

	for (const candidate of candidates) {
		if (packed.has(candidate)) return candidate;
	}
	return null;
}

function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

export function relativeImportSpecifiers(source: string): string[] {
	const specifiers: string[] = [];
	const body = stripComments(source);
	RELATIVE_IMPORT.lastIndex = 0;
	for (const match of body.matchAll(RELATIVE_IMPORT)) {
		const specifier = match[1] ?? match[2];
		if (!specifier || BARE_OR_VIRTUAL.test(specifier)) continue;
		specifiers.push(specifier);
	}
	return specifiers;
}

function firstJsonValue(text: string): unknown {
	const curly = text.indexOf("{");
	const square = text.indexOf("[");
	const start = curly === -1 ? square : square === -1 ? curly : Math.min(curly, square);
	if (start === -1) {
		throw new Error(`npm pack --json produced no JSON:\n${text}`);
	}
	const opener = text[start];
	const closer = opener === "{" ? "}" : "]";
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = start; i < text.length; i++) {
		const ch = text[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') {
			inString = true;
			continue;
		}
		if (ch === opener) depth++;
		else if (ch === closer) depth--;
		if (depth === 0) {
			return JSON.parse(text.slice(start, i + 1));
		}
	}
	throw new Error(`npm pack --json produced truncated JSON:\n${text}`);
}

function parseNpmPackJson(stdout: string): { name?: string; files?: Array<{ path: string }> } {
	const parsed: unknown = firstJsonValue(stdout);
	if (Array.isArray(parsed)) {
		const first = parsed[0];
		if (first && typeof first === "object") {
			return first as { name?: string; files?: Array<{ path: string }> };
		}
	}
	if (parsed && typeof parsed === "object") {
		return parsed as { name?: string; files?: Array<{ path: string }> };
	}
	throw new Error(`npm pack --json produced an unexpected shape:\n${stdout}`);
}

export function packedFilesFor(packageDir: string): PackagePack {
	const result = spawnSync(
		"npm",
		["pack", "--dry-run", "--json", "--ignore-scripts", "--loglevel=error"],
		{
			cwd: packageDir,
			encoding: "utf8",
			maxBuffer: 16 * 1024 * 1024,
			env: { ...process.env, npm_config_loglevel: "error" },
		},
	);
	if (result.status !== 0) {
		throw new Error(
			`npm pack --dry-run failed in ${packageDir}:\n${result.stderr || result.stdout}`,
		);
	}
	const listing = parseNpmPackJson(result.stdout || result.stderr || "");
	const files = new Set((listing.files ?? []).map((file) => file.path.replace(/\\/g, "/")));
	const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
		name: string;
	};
	return { dir: packageDir, name: listing.name ?? pkg.name, files };
}

export function publicPackageDirs(repoRoot = REPO_ROOT): string[] {
	const packagesDir = join(repoRoot, "packages");
	return readdirSync(packagesDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => join(packagesDir, entry.name))
		.filter((dir) => {
			const pkgPath = join(dir, "package.json");
			if (!existsSync(pkgPath)) return false;
			const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { private?: boolean };
			return pkg.private !== true;
		})
		.sort();
}

export function failuresInPack(pack: PackagePack): PackedImportFailure[] {
	const failures: PackedImportFailure[] = [];
	for (const file of pack.files) {
		if (file.endsWith(".map") || !CODE_FILE.test(file)) continue;
		const abs = join(pack.dir, file);
		if (!existsSync(abs)) continue;
		const specifiers = relativeImportSpecifiers(readFileSync(abs, "utf8"));
		for (const specifier of specifiers) {
			if (resolveAgainstPacked(file, specifier, pack.files)) continue;
			failures.push({ packageName: pack.name, file, specifier });
		}
	}
	return failures;
}

export function checkPackedImports(repoRoot = REPO_ROOT): PackedImportFailure[] {
	const failures: PackedImportFailure[] = [];
	for (const dir of publicPackageDirs(repoRoot)) {
		failures.push(...failuresInPack(packedFilesFor(dir)));
	}
	return failures;
}

function formatFailures(failures: PackedImportFailure[]): string {
	return failures
		.map(
			(failure) =>
				`${failure.packageName}: ${failure.file} imports "${failure.specifier}" which is not in the packed tarball`,
		)
		.join("\n");
}

export function assertPackedImports(repoRoot = REPO_ROOT): void {
	const failures = checkPackedImports(repoRoot);
	if (failures.length > 0) {
		throw new Error(
			`Relative imports must resolve to files npm pack actually ships:\n${formatFailures(failures)}`,
		);
	}
}

if (import.meta.main) {
	assertPackedImports();
	const dirs = publicPackageDirs();
	const names = dirs.map((dir) => relative(REPO_ROOT, dir)).join(", ");
	console.log(`Packed relative imports resolve (${dirs.length} packages: ${names}).`);
}
