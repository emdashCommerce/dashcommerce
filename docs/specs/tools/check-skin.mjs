#!/usr/bin/env node
// Draft validator for DashCommerce skins (docs/specs/templates-and-skins.md §4.2).
// No dependencies. Usage:
//   node docs/specs/tools/check-skin.mjs <skin-dir> [<skin-dir>...]
// A skin dir holds dashcommerce-skin.json and the CSS file it names (default skin.css).
// Exits 1 when any skin has errors. Warnings never fail the check.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");

const REQUIRED_TOKENS = [
	"--bg",
	"--bg-2",
	"--bg-3",
	"--surface",
	"--surface-2",
	"--text",
	"--text-mid",
	"--text-muted",
	"--accent",
	"--accent-on",
	"--gold",
	"--gold-light",
	"--gold-dim",
	"--ember",
	"--ember-bg",
	"--success",
	"--success-bg",
	"--border",
	"--border-mid",
	"--border-strong",
	"--font-sans",
	"--font-display",
	"--font-mono",
	"--radius",
	"--radius-lg",
	"--wide",
	"--narrow",
];
const MAX_BYTES = 40 * 1024;
const MAX_DATA_URI = 8 * 1024;
const HIDING = /^(display\s*:\s*none|visibility\s*:\s*hidden|content\s*:|order\s*:)/i;

// Class names used by core's storefront components and islands: a skin may restyle them but not hide or reorder them.
function coreClasses() {
	const roots = ["packages/core/src/astro/components", "packages/core/src/astro/islands"].map((p) =>
		join(repo, p),
	);
	const names = new Set();
	for (const root of roots) {
		if (!existsSync(root)) continue;
		for (const f of readdirSync(root)) {
			const src = readFileSync(join(root, f), "utf8");
			for (const m of src.matchAll(/class(?:Name)?=["'`{]([^"'`}]+)["'`}]/g))
				for (const c of m[1].split(/\s+/)) if (/^[a-z][a-z0-9_-]+$/i.test(c)) names.add(c);
		}
	}
	return names;
}

// Minimal CSS walker: yields { selector, decls, at } for every style rule, and at-rules seen.
function walk(input) {
	const css = input.replace(/\/\*[\s\S]*?\*\//g, "");
	const rules = [];
	const atRules = [];
	let i = 0;
	const stack = [];
	let buf = "";
	while (i < css.length) {
		const ch = css[i];
		if (ch === '"' || ch === "'") {
			const end = css.indexOf(ch, i + 1);
			buf += css.slice(i, end + 1);
			i = end + 1;
			continue;
		}
		if (ch === "{") {
			const head = buf.trim();
			buf = "";
			if (head.startsWith("@")) {
				atRules.push(head);
				stack.push({ at: head });
			} else {
				// style rule: read declarations to matching }
				let depth = 1;
				let j = i + 1;
				while (j < css.length && depth) {
					if (css[j] === "{") depth++;
					else if (css[j] === "}") depth--;
					j++;
				}
				const body = css.slice(i + 1, j - 1);
				const at = stack.map((s) => s.at).join(" ");
				if (stack.some((s) => /^@(-webkit-)?keyframes/.test(s.at))) {
					i = j;
					continue;
				}
				rules.push({
					selector: head,
					decls: body
						.split(";")
						.map((d) => d.trim())
						.filter(Boolean),
					at,
				});
				i = j;
				continue;
			}
		} else if (ch === "}") {
			stack.pop();
			buf = "";
		} else if (ch === ";" && !stack.length && buf.trim().startsWith("@")) {
			atRules.push(buf.trim());
			buf = "";
		} else buf += ch;
		i++;
	}
	return { rules, atRules };
}

function splitSelectors(sel) {
	const out = [];
	let depth = 0;
	let cur = "";
	for (const c of sel) {
		if (c === "(") depth++;
		if (c === ")") depth--;
		if (c === "," && !depth) {
			out.push(cur.trim());
			cur = "";
		} else cur += c;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}

function checkSkin(dir, core) {
	const errors = [];
	const warnings = [];
	const manifestPath = join(dir, "dashcommerce-skin.json");
	if (!existsSync(manifestPath)) return { errors: ["missing dashcommerce-skin.json"], warnings };
	const m = JSON.parse(readFileSync(manifestPath, "utf8"));
	for (const k of ["id", "name", "version", "core", "tokenContract", "colorScheme", "swatch"])
		if (m[k] === undefined) errors.push(`manifest: missing "${k}"`);
	if (m.id && !/^[a-z][a-z0-9-]{1,39}$/.test(m.id)) errors.push(`manifest: bad id "${m.id}"`);
	if (m.fonts && m.fonts.split("&").filter((p) => p.startsWith("family=")).length > 3)
		errors.push("manifest: more than three font families");
	const cssPath = join(dir, m.css || "skin.css");
	if (!existsSync(cssPath))
		return { errors: [...errors, `missing ${m.css || "skin.css"}`], warnings };
	const css = readFileSync(cssPath, "utf8");
	const bytes = statSync(cssPath).size;
	if (bytes > MAX_BYTES) errors.push(`CSS is ${(bytes / 1024).toFixed(1)} KB (limit 40 KB)`);
	const scope = `html[data-skin="${m.id}"]`;
	const { rules, atRules } = walk(css);

	for (const a of atRules)
		if (/^@import/i.test(a))
			errors.push(`@import is not allowed (declare fonts in the manifest): ${a.slice(0, 60)}`);
	for (const u of css.matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g)) {
		const v = u[2];
		if (v.startsWith("data:")) {
			if (v.length > MAX_DATA_URI) errors.push("data: URI over 8 KB");
		} else errors.push(`external url() not allowed: ${v.slice(0, 60)}`);
	}

	const set = new Set();
	const hidden = new Map();
	let important = 0;
	let unscoped = 0;
	for (const r of rules) {
		for (const s of splitSelectors(r.selector)) {
			if (!s.startsWith(scope)) {
				unscoped++;
				if (unscoped <= 5) errors.push(`selector not scoped under ${scope}: ${s.slice(0, 80)}`);
			}
			const isRoot = s === scope;
			for (const d of r.decls) {
				if (/!important/.test(d)) important++;
				const prop = d.split(":")[0].trim();
				if (isRoot && prop.startsWith("--")) set.add(prop);
				if (HIDING.test(d)) {
					const classes = [...s.matchAll(/\.([a-z][a-z0-9_-]+)/gi)].map((x) => x[1]);
					const hitsCore = classes.filter((c) => core.has(c));
					const key = hitsCore.length ? "core" : "template";
					const list = hidden.get(key) || [];
					list.push(`${s.slice(0, 70)} { ${d.slice(0, 40)} }`);
					hidden.set(key, list);
				}
			}
		}
	}
	if (unscoped > 5) errors.push(`…and ${unscoped - 5} more unscoped selectors`);
	const missing = REQUIRED_TOKENS.filter((t) => !set.has(t));
	if (missing.length) errors.push(`required tokens not set on ${scope}: ${missing.join(" ")}`);
	for (const h of hidden.get("core") || []) errors.push(`hides or reorders a core component: ${h}`);
	const tpl = hidden.get("template") || [];
	if (tpl.length)
		warnings.push(`hides or reorders ${tpl.length} template (non-core) element(s), e.g. ${tpl[0]}`);
	if (important) warnings.push(`${important} declaration(s) use !important`);
	if (/@keyframes|animation\s*:/.test(css) && !/prefers-reduced-motion\s*:\s*reduce/.test(css))
		errors.push("uses animation without a prefers-reduced-motion: reduce block");
	return { errors, warnings, bytes, rules: rules.length };
}

const dirs = process.argv.slice(2);
if (!dirs.length) {
	console.error("usage: node check-skin.mjs <skin-dir>...");
	process.exit(2);
}
const core = coreClasses();
let failed = 0;
for (const d of dirs) {
	const r = checkSkin(resolve(d), core);
	const ok = !r.errors.length;
	failed += ok ? 0 : 1;
	console.log(
		`${ok ? "✓" : "✗"} ${d}${r.bytes ? ` (${(r.bytes / 1024).toFixed(1)} KB, ${r.rules} rules)` : ""}`,
	);
	for (const e of r.errors) console.log(`  error: ${e}`);
	for (const w of r.warnings) console.log(`  warn:  ${w}`);
}
process.exit(failed ? 1 : 0);
