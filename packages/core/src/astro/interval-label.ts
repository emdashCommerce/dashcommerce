/**
 * A subscription's billing period in words: "month", "3 months".
 * Used after "/" or "every" in the admin and the customer portal.
 *
 * Lives in `src/astro` because storefront islands ship as source (see
 * package.json `files` / `./astro/islands/*`). Relative imports from those
 * files must resolve inside the published tree.
 */
export function intervalLabel(interval: string, count = 1): string {
	return count > 1 ? `${count} ${interval}s` : interval;
}
