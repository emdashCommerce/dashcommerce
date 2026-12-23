/**
 * Subscription lifecycle — merchant + customer self-service actions.
 *
 * Stripe subscriptions call Stripe first (with Idempotency-Key) and wait for
 * the resulting `customer.subscription.updated` webhook to refresh the local
 * row. Pause and resume also save Stripe's reply at once, so the admin's
 * Resume button shows (or goes) without waiting for that webhook, which
 * stays the source of truth. Provider-managed subscriptions (Flutterwave Payment Plans) call the
 * provider and update the local row immediately, because their cancellation
 * is not delivered as a subscription webhook.
 */

import type { PluginContext } from "emdash";
import {
	type ProviderSubscriptionActionInput,
	type ProviderSubscriptionInfo,
	SubscriptionActionRefusedError,
	getPaymentProvider,
	loadPaymentProviderCredentials,
	requirePaymentProvider,
} from "../payment-provider";
import type { StripeClientOptions } from "../stripe/client";
import {
	cancelSubscription as stripeCancel,
	updateSubscription as stripeUpdate,
	type StripeSubscription,
} from "../stripe/subscriptions";
import type { Subscription } from "../types";
import { findSubscription, upsertFromStripe } from "./create";
import { inTrial, updateProviderSubscription } from "./provider";

export type CancelMode = "immediate" | "at_period_end";

export interface CancelInput {
	subscriptionId: string; // our local id
	mode: CancelMode;
	/** Required for Stripe; ignored for a provider-managed subscription. */
	client?: StripeClientOptions;
}

export async function cancel(
	ctx: PluginContext,
	input: CancelInput,
): Promise<StripeSubscription | ProviderSubscriptionInfo> {
	const local = await loadLocal(ctx, input.subscriptionId);
	if (isProviderManaged(local)) {
		const info = await providerCancel(ctx, local, input.mode);
		await saveProviderState(ctx, local, info, {
			cancelAtPeriodEnd: info.cancelAtPeriodEnd ?? input.mode === "at_period_end",
			canceledAt:
				info.status === "canceled" ? (info.canceledAt ?? new Date().toISOString()) : undefined,
		});
		return info;
	}

	const client = requireStripeClient(input.client);
	// A cancel at period end is keyed on the row's last change as well: a
	// merchant may cancel, keep and cancel again, and Stripe replays a reused
	// key's first reply.
	const idemKey =
		input.mode === "immediate"
			? `sub-cancel:${local.stripeSubscriptionId}:immediate`
			: `sub-cancel:${local.stripeSubscriptionId}:at_period_end:${local.updatedAt}`;
	if (input.mode === "immediate") {
		return stripeCancel(ctx, local.stripeSubscriptionId, client, idemKey);
	}
	return stripeUpdate(
		ctx,
		local.stripeSubscriptionId,
		{ cancelAtPeriodEnd: true },
		client,
		idemKey,
	);
}

export interface PauseInput {
	subscriptionId: string;
	behavior?: "keep_as_draft" | "mark_uncollectible" | "void";
	resumesAt?: number; // unix seconds
	client?: StripeClientOptions;
}

export async function pause(ctx: PluginContext, input: PauseInput): Promise<StripeSubscription> {
	const local = await loadLocal(ctx, input.subscriptionId);
	if (isProviderManaged(local)) {
		throw new SubscriptionActionRefusedError(
			`${local.providerId} does not support pausing subscriptions`,
		);
	}
	const client = requireStripeClient(input.client);
	// `updatedAt` makes each pause its own request: Stripe replays its first
	// answer to a repeated key, so a later pause would change nothing.
	const idemKey = `sub-pause:${local.stripeSubscriptionId}:${input.resumesAt ?? "open"}:${local.updatedAt}`;
	const updated = await stripeUpdate(
		ctx,
		local.stripeSubscriptionId,
		{
			pauseCollection: {
				behavior: input.behavior ?? "mark_uncollectible",
				...(input.resumesAt !== undefined ? { resumesAt: input.resumesAt } : {}),
			},
		},
		client,
		idemKey,
	);
	await saveStripeReply(ctx, updated);
	return updated;
}

export interface ResumeInput {
	subscriptionId: string;
	client?: StripeClientOptions;
}

export async function resume(
	ctx: PluginContext,
	input: ResumeInput,
): Promise<StripeSubscription | ProviderSubscriptionInfo> {
	const local = await loadLocal(ctx, input.subscriptionId);
	if (isProviderManaged(local)) {
		const info = await providerResume(ctx, local);
		await saveProviderState(ctx, local, info, { cancelAtPeriodEnd: false }, true);
		return info;
	}

	const client = requireStripeClient(input.client);
	const idemKey = `sub-resume:${local.stripeSubscriptionId}:${local.updatedAt}`;
	const updated = await stripeUpdate(
		ctx,
		local.stripeSubscriptionId,
		{ pauseCollection: null },
		client,
		idemKey,
	);
	await saveStripeReply(ctx, updated);
	return updated;
}

/**
 * Store Stripe's reply to a pause or resume on the local row, as the
 * webhook would. Stripe has already made the change, so a failure here is
 * logged and the webhook fixes the row later.
 */
async function saveStripeReply(ctx: PluginContext, sub: StripeSubscription): Promise<void> {
	try {
		await upsertFromStripe(ctx, sub);
	} catch (err) {
		ctx.log.warn("Could not save Stripe's reply to a subscription action", {
			stripeSubscriptionId: sub.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

const ENDED: Subscription["status"][] = ["canceled", "incomplete_expired"];

export interface KeepInput {
	subscriptionId: string;
	client?: StripeClientOptions;
}

/**
 * Undo a cancel at period end before the period ends. Stripe updates the
 * local row through its `customer.subscription.updated` webhook, as cancel
 * does; another provider's reply is saved at once.
 */
export async function keep(
	ctx: PluginContext,
	input: KeepInput,
): Promise<StripeSubscription | ProviderSubscriptionInfo> {
	const local = await loadLocal(ctx, input.subscriptionId);
	if (!local.cancelAtPeriodEnd || ENDED.includes(local.status)) {
		throw new SubscriptionActionRefusedError(
			"This subscription isn't set to cancel at the end of its period.",
		);
	}
	if (isProviderManaged(local)) {
		const info = await providerKeep(ctx, local);
		await saveProviderState(ctx, local, info, { cancelAtPeriodEnd: false });
		return info;
	}

	const client = requireStripeClient(input.client);
	const idemKey = `sub-keep:${local.stripeSubscriptionId}:${local.updatedAt}`;
	return stripeUpdate(
		ctx,
		local.stripeSubscriptionId,
		{ cancelAtPeriodEnd: false },
		client,
		idemKey,
	);
}

export interface ChangePlanInput {
	subscriptionId: string;
	/** Stripe subscription-item id to update. */
	stripeItemId: string;
	newPriceId: string;
	quantity?: number;
	prorationBehavior?: "create_prorations" | "none" | "always_invoice";
	client?: StripeClientOptions;
}

export async function changePlan(
	ctx: PluginContext,
	input: ChangePlanInput,
): Promise<StripeSubscription> {
	const local = await loadLocal(ctx, input.subscriptionId);
	if (isProviderManaged(local)) {
		throw new SubscriptionActionRefusedError(
			`${local.providerId} does not support changing plans in place`,
		);
	}
	const client = requireStripeClient(input.client);
	const idemKey = `sub-change:${local.stripeSubscriptionId}:${input.newPriceId}`;
	return stripeUpdate(
		ctx,
		local.stripeSubscriptionId,
		{
			items: [
				{
					id: input.stripeItemId,
					price: input.newPriceId,
					...(input.quantity !== undefined ? { quantity: input.quantity } : {}),
				},
			],
			prorationBehavior: input.prorationBehavior ?? "create_prorations",
		},
		client,
		idemKey,
	);
}

function isProviderManaged(sub: Subscription): boolean {
	return Boolean(sub.providerId && sub.providerId !== "stripe");
}

function requireStripeClient(client: StripeClientOptions | undefined): StripeClientOptions {
	if (!client) throw new Error("Stripe not configured");
	return client;
}

async function providerCancel(
	ctx: PluginContext,
	local: Subscription,
	mode: CancelMode,
): Promise<ProviderSubscriptionInfo> {
	const provider = requirePaymentProvider(local.providerId ?? "");
	if (!provider.cancelSubscription) {
		throw new SubscriptionActionRefusedError(
			`${provider.label} does not support cancelling subscriptions`,
		);
	}
	const creds = await loadPaymentProviderCredentials(ctx.kv, provider.id);
	if (!creds) throw new Error(`Payment provider "${provider.id}" is not configured`);
	return provider.cancelSubscription(
		ctx,
		{ ...providerActionInput(local), atPeriodEnd: mode === "at_period_end" },
		creds,
	);
}

/**
 * Whether a cancelled or paused subscription can be resumed: Stripe can, and
 * another provider only if it implements `resumeSubscription`. The admin and
 * the customer's subscription page offer Resume only when this is true.
 */
export function providerCanResume(sub: Subscription): boolean {
	const providerId = sub.providerId ?? "stripe";
	if (providerId === "stripe") return true;
	return typeof getPaymentProvider(providerId)?.resumeSubscription === "function";
}

/**
 * Whether a cancel at period end can be undone: Stripe can, and another
 * provider only if it implements `keepSubscription`. The admin offers
 * "Keep subscription" only when this is true.
 */
export function providerCanKeep(sub: Subscription): boolean {
	const providerId = sub.providerId ?? "stripe";
	if (providerId === "stripe") return true;
	return typeof getPaymentProvider(providerId)?.keepSubscription === "function";
}

async function providerKeep(
	ctx: PluginContext,
	local: Subscription,
): Promise<ProviderSubscriptionInfo> {
	const provider = requirePaymentProvider(local.providerId ?? "");
	if (!provider.keepSubscription) {
		throw new SubscriptionActionRefusedError(`${provider.label} can't undo a cancellation.`);
	}
	const creds = await loadPaymentProviderCredentials(ctx.kv, provider.id);
	if (!creds) throw new Error(`Payment provider "${provider.id}" is not configured`);
	return provider.keepSubscription(ctx, providerActionInput(local), creds);
}

async function providerResume(
	ctx: PluginContext,
	local: Subscription,
): Promise<ProviderSubscriptionInfo> {
	const provider = requirePaymentProvider(local.providerId ?? "");
	if (!provider.resumeSubscription) {
		throw new SubscriptionActionRefusedError(
			`${provider.label} does not support resuming subscriptions`,
		);
	}
	const creds = await loadPaymentProviderCredentials(ctx.kv, provider.id);
	if (!creds) throw new Error(`Payment provider "${provider.id}" is not configured`);
	return provider.resumeSubscription(ctx, providerActionInput(local), creds);
}

/** The provider's ids for a local subscription, with the ref and token core has stored. */
function providerActionInput(local: Subscription): ProviderSubscriptionActionInput {
	return {
		providerSubscriptionId: local.providerSubscriptionId ?? local.stripeSubscriptionId,
		...(local.providerSubscriptionRef
			? { providerSubscriptionRef: local.providerSubscriptionRef }
			: {}),
		...(local.providerSubscriptionToken
			? { providerSubscriptionToken: local.providerSubscriptionToken }
			: {}),
	};
}

async function saveProviderState(
	ctx: PluginContext,
	local: Subscription,
	info: ProviderSubscriptionInfo,
	extra: { cancelAtPeriodEnd?: boolean; canceledAt?: string },
	resume = false,
): Promise<void> {
	await updateProviderSubscription(ctx, local.id, (current) => {
		if (!resume && current.status === "canceled") return;
		const updated: Subscription = {
			...current,
			status: inTrial(current) && info.status === "active" ? "trialing" : info.status,
			...(info.currentPeriodStart ? { currentPeriodStart: info.currentPeriodStart } : {}),
			...(info.currentPeriodEnd ? { currentPeriodEnd: info.currentPeriodEnd } : {}),
			cancelAtPeriodEnd: extra.cancelAtPeriodEnd ?? current.cancelAtPeriodEnd,
			...(extra.canceledAt ? { canceledAt: extra.canceledAt } : {}),
			...(info.providerSubscriptionRef
				? { providerSubscriptionRef: info.providerSubscriptionRef }
				: {}),
			...(info.providerSubscriptionToken
				? { providerSubscriptionToken: info.providerSubscriptionToken }
				: {}),
			updatedAt: new Date().toISOString(),
		};
		if (resume && info.status !== "canceled") delete updated.canceledAt;
		return updated;
	});
}

async function loadLocal(ctx: PluginContext, id: string): Promise<Subscription> {
	// Accept either our uuid or the provider id for convenience.
	const directRes = await (
		ctx.storage as unknown as {
			subscriptions: { get(id: string): Promise<Subscription | null> };
		}
	).subscriptions.get(id);
	if (directRes) return { ...(directRes as Subscription), id };
	const byProvider = await findSubscription(ctx, id);
	if (byProvider) return byProvider;
	throw new Error(`Subscription ${id} not found`);
}
