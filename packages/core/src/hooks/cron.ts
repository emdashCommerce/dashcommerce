/**
 * Cron handler — fires on each scheduled task matching our plugin.
 *
 * Tasks registered (via `plugin:install` in phase 17):
 *   - `sweep-stock-locks` every 5 min → release expired cart locks,
 *     forget expired early subscription events whose subscription never
 *     appeared, retry card-check free trials that haven't finished
 *     (started their subscription and refunded the check), and forget
 *     expired early disputes whose payment never became an order.
 *
 * Future (wired in later phases):
 *   - `dunning-retry` daily → phase 7 subscription retries
 *   - `abandoned-cart-recover` hourly → phase 11
 */

import type { PluginContext } from "emdash";
import { recoverAbandoned } from "../abandoned-cart/recover";
import { sweepExpiredLocks } from "../cart/lock";
import { sweepExpiredPendingDisputes } from "../orders/dispute";
import { linkTrialSubscription } from "../routes/webhook";
import { sweepCardCheckTrials } from "../subscriptions/card-check";
import { sweepExpiredPendingSubscriptionEvents } from "../subscriptions/provider";

/**
 * Minimal CronEvent shape — emdash's runtime type is not re-exported from
 * the package root. We model only the fields we read.
 */
export interface CronEvent {
	name: string;
	data?: Record<string, unknown>;
	scheduledAt: string;
}

export const SWEEP_STOCK_LOCKS = "sweep-stock-locks";
export const ABANDONED_CART_SCAN = "abandoned-cart-scan";

export async function cronHandler(event: CronEvent, ctx: PluginContext): Promise<void> {
	switch (event.name) {
		case SWEEP_STOCK_LOCKS: {
			const swept = await sweepExpiredLocks(ctx);
			if (swept > 0) {
				ctx.log.info(`Swept ${swept} expired stock lock(s)`, { task: event.name });
			}
			const early = await sweepExpiredPendingSubscriptionEvents(ctx);
			if (early > 0) {
				ctx.log.info(`Forgot ${early} expired early subscription event(s) with no subscription`, {
					task: event.name,
				});
			}
			const trials = await sweepCardCheckTrials(ctx, linkTrialSubscription(ctx));
			if (trials > 0) {
				ctx.log.info(`Retried ${trials} unfinished card-check free trial(s)`, {
					task: event.name,
				});
			}
			const disputes = await sweepExpiredPendingDisputes(ctx);
			if (disputes > 0) {
				ctx.log.info(`Forgot ${disputes} expired early dispute(s) with no order`, {
					task: event.name,
				});
			}
			return;
		}
		case ABANDONED_CART_SCAN: {
			const { sent, scanned } = await recoverAbandoned(ctx);
			if (sent > 0 || scanned > 0) {
				ctx.log.info(`Abandoned-cart scan: sent ${sent} of ${scanned}`, {
					task: event.name,
				});
			}
			return;
		}
		default:
			ctx.log.debug("Unhandled cron task", { name: event.name });
	}
}
