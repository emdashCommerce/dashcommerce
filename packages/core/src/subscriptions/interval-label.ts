/**
 * A subscription's billing period in words: "month", "3 months".
 * Used after "/" or "every" in the admin and the customer portal.
 */
export function intervalLabel(interval: string, count = 1): string {
	return count > 1 ? `${count} ${interval}s` : interval;
}
