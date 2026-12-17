/** Words for the admin's vendor application screens. */

import type { VendorApplicationMode } from "../settings/schema";

export const APPLICATION_MODE_LABELS: Record<VendorApplicationMode, string> = {
	approve: "Approve each application",
	open: "Anyone can sign up",
	closed: "Closed",
};

/** "3 hours ago" for an application's `createdAt`. */
export function applicationAge(createdAt: string, now = Date.now()): string {
	const minutes = Math.floor((now - Date.parse(createdAt)) / 60_000);
	const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
	if (minutes < 1) return "just now";
	if (minutes < 60) return plural(minutes, "minute");
	if (minutes < 24 * 60) return plural(Math.floor(minutes / 60), "hour");
	return plural(Math.floor(minutes / (24 * 60)), "day");
}
