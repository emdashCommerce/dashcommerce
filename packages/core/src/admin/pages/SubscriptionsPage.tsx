/**
 * Subscriptions admin — list with filters + pagination via
 * `useListControls`, plus cancel/pause/resume with confirm dialogs,
 * per-row pending states, and toast feedback.
 *
 * The payment provider is the source of truth for subscription state, so we
 * deliberately avoid optimistic updates: after every action we reload the
 * list so the row reflects whatever webhook response came back.
 */

import { useCallback, useMemo, useState } from "react";
import {
	Alert,
	Button,
	Card,
	Input,
	Loading,
	Select,
	Table,
	confirm,
	toast,
	usePluginAPI,
} from "../kit";
import { MoneyDisplay } from "../ui/MoneyDisplay";
import { StatusBadge } from "../ui/StatusBadge";
import { EmptyState } from "../ui/EmptyState";
import { intervalLabel } from "../../subscriptions/interval-label";
import { renewalAmountOf } from "../../subscriptions/renewal-amount";
import type { Subscription, SubscriptionStatus } from "../../types";
import { useListControls } from "../hooks/useListControls";
import { T } from "../theme";

/**
 * A list row. The admin API adds the provider's label and how the provider
 * can cancel (`at_period_end`, `immediate` or both).
 */
type SubscriptionRow = Subscription & {
	providerLabel?: string;
	cancelOptions?: Array<"at_period_end" | "immediate">;
	/** False when the provider can't resume a cancelled subscription. */
	canResume?: boolean;
	/** Whether "Keep subscription" can undo a cancel at period end here. */
	canKeep?: boolean;
};

type Action = "cancel-eop" | "cancel-now" | "pause" | "resume" | "keep";

interface SubscriptionsFilters {
	status: SubscriptionStatus | "";
	email: string;
	productId: string;
	from: string;
	to: string;
}

const STATUS_FILTERS: {
	value: SubscriptionsFilters["status"];
	label: string;
}[] = [
	{ value: "", label: "Any status" },
	{ value: "active", label: "Active" },
	{ value: "trialing", label: "Trialing" },
	{ value: "past_due", label: "Past due" },
	{ value: "paused", label: "Paused" },
	{ value: "canceled", label: "Canceled" },
	{ value: "unpaid", label: "Unpaid" },
];

const INITIAL: SubscriptionsFilters = {
	status: "",
	email: "",
	productId: "",
	from: "",
	to: "",
};

function isCancellable(sub: Subscription): boolean {
	const cancelled: SubscriptionStatus[] = ["canceled", "incomplete_expired"];
	return !cancelled.includes(sub.status) && !sub.cancelAtPeriodEnd;
}

function isProviderManaged(sub: Subscription): boolean {
	return Boolean(sub.providerId && sub.providerId !== "stripe");
}

/** The cancel buttons to offer. Rows from an older API: Stripe both, others now only. */
/** "Cancel at trial end" while a trial runs: its current period ends with the trial. */
function cancelAtEndLabel(sub: SubscriptionRow): string {
	return sub.status === "trialing" ? "Cancel at trial end" : "Cancel at period end";
}

function cancelOptions(sub: SubscriptionRow): Array<"at_period_end" | "immediate"> {
	if (sub.cancelOptions) return sub.cancelOptions;
	return isProviderManaged(sub) ? ["immediate"] : ["at_period_end", "immediate"];
}

function isPausable(sub: Subscription): boolean {
	return (sub.status === "active" || sub.status === "trialing") && !isProviderManaged(sub);
}

/** A cancel at period end that hasn't happened yet, on a provider that can undo it. */
function isKeepable(sub: SubscriptionRow): boolean {
	const ended: SubscriptionStatus[] = ["canceled", "incomplete_expired"];
	return sub.cancelAtPeriodEnd && !ended.includes(sub.status) && sub.canKeep === true;
}

function isResumable(sub: SubscriptionRow): boolean {
	if (sub.canResume === false) return false;
	return sub.status === "paused" || (isProviderManaged(sub) && sub.status === "canceled");
}

export function SubscriptionsPage() {
	const api = usePluginAPI();
	const [pending, setPending] = useState<{ id: string; action: Action } | null>(null);

	const buildQuery = useMemo(
		() => (f: SubscriptionsFilters) => ({
			status: f.status || undefined,
			email: f.email.trim() || undefined,
			productId: f.productId.trim() || undefined,
			from: f.from || undefined,
			to: f.to || undefined,
		}),
		[],
	);

	const { filters, setFilter, resetFilters, items, loading, error, hasMore, loadMore, reload } =
		useListControls<SubscriptionsFilters, SubscriptionRow>({
			api,
			endpoint: "admin/subscriptions",
			initialFilters: INITIAL,
			buildQuery,
			limit: 50,
		});

	const act = useCallback(
		async (sub: SubscriptionRow, action: Action): Promise<void> => {
			if (pending) return;
			if (action === "cancel-now" || action === "cancel-eop") {
				const immediate = action === "cancel-now";
				const ok = await confirm({
					title: immediate ? "Cancel subscription now?" : `${cancelAtEndLabel(sub)}?`,
					description: immediate
						? "The customer loses access immediately. Any remaining time in the current period is not refunded automatically."
						: `The customer isn't charged again. Access continues until ${new Date(sub.currentPeriodEnd).toLocaleDateString()}, then ${sub.providerLabel ?? "the payment provider"} ends the subscription.`,
					confirmLabel: immediate ? "Cancel now" : cancelAtEndLabel(sub),
					destructive: true,
				});
				if (!ok) return;
			}
			if (action === "pause") {
				const ok = await confirm({
					title: "Pause subscription?",
					description:
						"The payment provider stops generating invoices until the subscription is resumed. The customer keeps their record but won't be billed.",
					confirmLabel: "Pause",
				});
				if (!ok) return;
			}
			setPending({ id: sub.id, action });
			try {
				const actionBase = `admin/subscriptions/action?id=${encodeURIComponent(sub.id)}`;
				if (action === "cancel-eop") {
					await api.post(`${actionBase}&action=cancel`, {
						mode: "at_period_end",
					});
					toast.success("Cancelling at period end");
				} else if (action === "cancel-now") {
					await api.post(`${actionBase}&action=cancel`, {
						mode: "immediate",
					});
					toast.success("Subscription cancelled");
				} else if (action === "pause") {
					await api.post(`${actionBase}&action=pause`, {});
					toast.success("Subscription paused");
				} else if (action === "resume") {
					await api.post(`${actionBase}&action=resume`, {});
					toast.success("Subscription resumed");
				} else if (action === "keep") {
					await api.post(`${actionBase}&action=keep`, {});
					toast.success("Subscription will renew");
				}
				await reload();
			} catch (err) {
				toast.error("Action failed", err instanceof Error ? err.message : String(err));
			} finally {
				setPending(null);
			}
		},
		[api, pending, reload],
	);

	const activeFilters = [
		filters.status,
		filters.email.trim(),
		filters.productId.trim(),
		filters.from,
		filters.to,
	].filter((v) => v !== "" && v !== undefined).length;

	return (
		<Card title="Subscriptions">
			<div
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
					gap: 12,
					marginBottom: 12,
				}}
			>
				<Select
					label="Status"
					value={filters.status}
					options={STATUS_FILTERS}
					onChange={(e) => setFilter("status", e.currentTarget.value as SubscriptionStatus | "")}
				/>
				<Input
					label="Customer email"
					value={filters.email}
					onChange={(e) => setFilter("email", e.currentTarget.value)}
					placeholder="e.g. alice@"
				/>
				<Input
					label="Product id"
					value={filters.productId}
					onChange={(e) => setFilter("productId", e.currentTarget.value)}
					placeholder="ULID or slug"
				/>
				<Input
					label="Created from"
					type="date"
					value={filters.from}
					onChange={(e) => setFilter("from", e.currentTarget.value)}
				/>
				<Input
					label="Created to"
					type="date"
					value={filters.to}
					onChange={(e) => setFilter("to", e.currentTarget.value)}
				/>
			</div>
			{activeFilters > 0 && (
				<div
					style={{
						display: "flex",
						gap: 8,
						alignItems: "center",
						marginBottom: 12,
					}}
				>
					<span style={{ color: T.textMuted, fontSize: 13 }}>
						{activeFilters} filter{activeFilters === 1 ? "" : "s"} applied
					</span>
					<Button size="sm" variant="secondary" onClick={resetFilters}>
						Clear
					</Button>
				</div>
			)}

			{error && (
				<Alert type="error" title="Could not load subscriptions">
					{error}
				</Alert>
			)}

			{items.length === 0 && !loading ? (
				<EmptyState
					title={activeFilters > 0 ? "No subscriptions match" : "No subscriptions yet"}
					description={
						activeFilters > 0
							? "Try widening your filters."
							: "Once a customer checks out with a subscription product, it will show up here."
					}
				/>
			) : (
				<>
					<Table<SubscriptionRow>
						data={items}
						getRowKey={(s) => s.id}
						columns={[
							{
								key: "provider",
								header: "Provider",
								render: (s) => s.providerLabel ?? s.providerId ?? "Stripe",
							},
							{
								key: "status",
								header: "Status",
								render: (s) => (
									<div
										style={{
											display: "flex",
											flexDirection: "column",
											gap: 4,
										}}
									>
										<StatusBadge status={s.status} />
										{s.status === "trialing" && s.trialEndsAt && (
											<span style={{ fontSize: 12, color: T.textMuted }}>
												Trial until {new Date(s.trialEndsAt).toLocaleDateString()}
											</span>
										)}
										{s.cancelAtPeriodEnd && (
											<span style={{ fontSize: 12, color: T.warning }}>
												{s.status === "trialing" ? "Cancels at trial end" : "Cancels at period end"}
											</span>
										)}
									</div>
								),
							},
							{
								key: "amt",
								header: "Amount",
								render: (s) => (
									<>
										<MoneyDisplay value={renewalAmountOf(s)} />
										<span style={{ color: T.textMuted }}>
											{" "}
											/ {intervalLabel(s.interval, s.intervalCount)}
										</span>
									</>
								),
							},
							{
								key: "period",
								header: "Current period",
								render: (s) =>
									`${new Date(s.currentPeriodStart).toLocaleDateString()} → ${new Date(
										s.currentPeriodEnd,
									).toLocaleDateString()}`,
							},
							{
								key: "act",
								header: "",
								render: (s) => (
									<SubscriptionActions sub={s} pending={pending} onAct={(a) => act(s, a)} />
								),
							},
						]}
					/>
					<div
						style={{
							display: "flex",
							justifyContent: "center",
							padding: 12,
						}}
					>
						{loading ? (
							<Loading label="Loading…" />
						) : hasMore ? (
							<Button variant="secondary" onClick={loadMore}>
								Load more
							</Button>
						) : items.length > 0 ? (
							<span style={{ color: T.textMuted, fontSize: 13 }}>
								End of results — {items.length} subscriptions
							</span>
						) : null}
					</div>
				</>
			)}
		</Card>
	);
}

function SubscriptionActions({
	sub,
	pending,
	onAct,
}: {
	sub: SubscriptionRow;
	pending: { id: string; action: Action } | null;
	onAct: (action: Action) => void;
}) {
	const isPendingHere = pending?.id === sub.id;
	const label = (action: Action, fallback: string): string => {
		if (isPendingHere && pending?.action === action) return "Working…";
		return fallback;
	};

	return (
		<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
			{isKeepable(sub) && (
				<Button
					size="sm"
					variant="secondary"
					disabled={isPendingHere}
					onClick={() => onAct("keep")}
				>
					{label("keep", "Keep subscription")}
				</Button>
			)}
			{isResumable(sub) && (
				<Button
					size="sm"
					variant="primary"
					disabled={isPendingHere}
					onClick={() => onAct("resume")}
				>
					{label("resume", "Resume")}
				</Button>
			)}
			{isPausable(sub) && (
				<Button
					size="sm"
					variant="secondary"
					disabled={isPendingHere}
					onClick={() => onAct("pause")}
				>
					{label("pause", "Pause")}
				</Button>
			)}
			{isCancellable(sub) && cancelOptions(sub).includes("at_period_end") && (
				<Button
					size="sm"
					variant="secondary"
					disabled={isPendingHere}
					onClick={() => onAct("cancel-eop")}
				>
					{label("cancel-eop", cancelAtEndLabel(sub))}
				</Button>
			)}
			{isCancellable(sub) && cancelOptions(sub).includes("immediate") && (
				<Button
					size="sm"
					variant="danger"
					disabled={isPendingHere}
					onClick={() => onAct("cancel-now")}
				>
					{label("cancel-now", "Cancel now")}
				</Button>
			)}
		</div>
	);
}
