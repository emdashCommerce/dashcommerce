/**
 * Rewrite the Contributors grid in README.md from GitHub's contributors
 * API plus merged pull request authors.
 *
 *   bun scripts/update-contributors.ts
 *
 * Skips bots and known AI co-author accounts. Uses each person's public
 * GitHub `name`, or their login when that is empty. Needs network access
 * to api.github.com; set GITHUB_TOKEN or GH_TOKEN to raise the rate limit.
 *
 * Markers in README.md: <!-- contributors:start --> … <!-- contributors:end -->
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const README = resolve(REPO_ROOT, "README.md");
const OWNER = "emdashCommerce";
const REPO = "dashcommerce";
const COLUMNS = 7;
const AVATAR_SIZE = 80;
const START = "<!-- contributors:start -->";
const END = "<!-- contributors:end -->";

/** Logins that are User-typed on GitHub but are AI co-author accounts, not people. */
const AI_LOGINS = new Set(["cursoragent", "claude", "copilot-swe-agent"]);

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

interface GhUser {
	login: string;
	id: number;
	type: string;
	name: string | null;
	avatar_url: string;
	html_url: string;
	contributions?: number;
}

interface ContributorRow {
	login: string;
	id: number;
	name: string;
	avatarUrl: string;
	profileUrl: string;
	commits: number;
	mergedPrs: number;
}

async function gh<T>(path: string): Promise<T> {
	const url = path.startsWith("http") ? path : `https://api.github.com${path}`;
	const headers: Record<string, string> = {
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "dashcommerce-update-contributors",
	};
	if (token) headers.Authorization = `Bearer ${token}`;
	const res = await fetch(url, { headers });
	if (!res.ok) {
		const body = await res.text();
		throw new Error(`${url}: HTTP ${res.status} ${body.slice(0, 400)}`);
	}
	return (await res.json()) as T;
}

async function paginateGh<T>(path: string): Promise<T[]> {
	const out: T[] = [];
	let page = 1;
	for (;;) {
		const sep = path.includes("?") ? "&" : "?";
		const batch = await gh<T[]>(`${path}${sep}per_page=100&page=${page}`);
		out.push(...batch);
		if (batch.length < 100) break;
		page += 1;
	}
	return out;
}

interface SearchIssues {
	total_count: number;
	incomplete_results: boolean;
	items: { number: number; user: { login: string } | null }[];
}

async function mergedPrAuthors(): Promise<Map<string, number>> {
	const counts = new Map<string, number>();
	let page = 1;
	let total = Number.POSITIVE_INFINITY;
	while ((page - 1) * 100 < total) {
		const data = await gh<SearchIssues>(
			`/search/issues?q=${encodeURIComponent(`repo:${OWNER}/${REPO} is:pr is:merged`)}&per_page=100&page=${page}`,
		);
		total = data.total_count;
		if (data.incomplete_results) {
			throw new Error("GitHub search returned incomplete results; retry later.");
		}
		for (const item of data.items) {
			const login = item.user?.login;
			if (!login) continue;
			counts.set(login, (counts.get(login) ?? 0) + 1);
		}
		if (data.items.length < 100) break;
		page += 1;
	}
	return counts;
}

function isSkipped(user: Pick<GhUser, "login" | "type" | "name">): boolean {
	if (user.type === "Bot") return true;
	if (user.login.endsWith("[bot]")) return true;
	if (AI_LOGINS.has(user.login.toLowerCase())) return true;
	if ((user.name ?? "").trim().toLowerCase() === "cursor agent") return true;
	return false;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function renderTable(people: ContributorRow[]): string {
	if (people.length === 0) {
		throw new Error("No human contributors found; refusing to rewrite README.");
	}
	const rows: string[] = [];
	for (let i = 0; i < people.length; i += COLUMNS) {
		const slice = people.slice(i, i + COLUMNS);
		const cells = slice.map((person) => {
			const label = escapeHtml(person.name);
			const src = `https://avatars.githubusercontent.com/u/${person.id}?v=4&amp;s=${AVATAR_SIZE}`;
			return `    <td align="center" valign="top" width="${Math.floor(100 / COLUMNS)}%">
      <a href="${person.profileUrl}">
        <img src="${src}" width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" alt="${label}" style="border-radius:50%" />
        <br />
        ${label}
      </a>
    </td>`;
		});
		rows.push(`  <tr>\n${cells.join("\n")}\n  </tr>`);
	}
	return `<table>\n${rows.join("\n")}\n</table>`;
}

const contributors = await paginateGh<GhUser>(`/repos/${OWNER}/${REPO}/contributors?anon=false`);
const prCounts = await mergedPrAuthors();
const byLogin = new Map<string, { commits: number; mergedPrs: number }>();

for (const c of contributors) {
	if (isSkipped(c)) continue;
	byLogin.set(c.login, { commits: c.contributions ?? 0, mergedPrs: 0 });
}
for (const [login, n] of prCounts) {
	const prev = byLogin.get(login);
	if (prev) {
		prev.mergedPrs = n;
	} else {
		byLogin.set(login, { commits: 0, mergedPrs: n });
	}
}

const people: ContributorRow[] = [];
for (const [login, stats] of byLogin) {
	const user = await gh<GhUser>(`/users/${encodeURIComponent(login)}`);
	if (isSkipped(user)) continue;
	const name = user.name?.trim() || user.login;
	people.push({
		login: user.login,
		id: user.id,
		name,
		avatarUrl: user.avatar_url,
		profileUrl: user.html_url || `https://github.com/${user.login}`,
		commits: stats.commits,
		mergedPrs: stats.mergedPrs,
	});
}

people.sort((a, b) => {
	if (b.commits !== a.commits) return b.commits - a.commits;
	if (b.mergedPrs !== a.mergedPrs) return b.mergedPrs - a.mergedPrs;
	return a.login.localeCompare(b.login, "en");
});

const readme = readFileSync(README, "utf8");
if (!readme.includes(START) || !readme.includes(END)) {
	throw new Error(`README.md is missing ${START} / ${END} markers.`);
}
const generated = `${START}\n${renderTable(people)}\n${END}`;
const next = readme.replace(new RegExp(`${START}[\\s\\S]*?${END}`), generated);
if (next === readme) {
	console.log(`${people.length} contributors unchanged: ${people.map((p) => p.login).join(", ")}`);
} else {
	writeFileSync(README, next);
	console.log(
		`${people.length} contributors → README.md: ${people.map((p) => `${p.name} (@${p.login})`).join(", ")}`,
	);
}
