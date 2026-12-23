/**
 * Order detail — status transitions, refunds, and full line-item history.
 *
 * Destructive/financial actions go through `confirm()` so cashier mistakes
 * don't immediately fire refunds. All write paths produce `toast`
 * notifications and are gated by a per-action pending state so rapid
 * double-clicks don't submit twice.
 */

import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { optionsText } from "../../astro/item-options";
import { orderTotalRows } from "../../astro/order-total-rows";
import { regionName } from "../../data/regions";
import { format as formatMoney, minorUnitsFactor } from "../../money";
import {
	AdminApiError,
	Alert,
	Button,
	Card,
	FormField,
	Input,
	Loading,
	NumberInput,
	Table,
	Toggle,
	confirm,
	toast,
	usePluginAPI,
} from "../kit";
import { MoneyDisplay } from "../ui/MoneyDisplay";
import { StatusBadge } from "../ui/StatusBadge";
import { EmptyState } from "../ui/EmptyState";
import type {
	Order,
	OrderDispute,
	OrderItem,
	OrderProviderSplitAllocation,
	OrderStatus,
	Refund,
} from "../../types";
import { T } from "../theme";

/** Stable id for one refund attempt, so a retry after a timeout is idempotent. */
function newRefundRequestId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return `refund:${crypto.randomUUID()}`;
	}
	return `refund:${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`;
}

// Allowed forward transitions mirrored from `../../orders/status.ts` so the
// UI can hide impossible targets without round-tripping to the server.
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
	pending: ["processing", "on-hold", "cancelled", "failed"],
	processing: [
		"completed",
		"on-hold",
		"cancelled",
		"refunded",
		"partially-refunded",
	],
	"on-hold": ["processing", "cancelled"],
	completed: ["refunded", "partially-refunded"],
	cancelled: [],
	refunded: [],
	"partially-refunded": ["refunded", "completed"],
	failed: ["pending", "cancelled"],
};

const DESTRUCTIVE_STATUSES: ReadonlySet<OrderStatus> = new Set([
	"cancelled",
	"refunded",
	"failed",
]);

/**
 * Completing an order means it shipped. With a dispute still open, ask first:
 * the customer may get the money back, and shipping loses the goods too.
 */
export function completeWarning(order: Pick<Order, "disputes">, next: OrderStatus): string | null {
	if (next !== "completed") return null;
	if (!(order.disputes ?? []).some((d) => d.status === "open")) return null;
	return "This order has an open dispute. If the customer wins it, they get the money back, so don't ship until it's resolved.";
}

const STATUS_LABEL: Record<OrderStatus, string> = {
	pending: "Pending",
	processing: "Processing",
	"on-hold": "On hold",
	completed: "Completed",
	cancelled: "Cancelled",
	refunded: "Refunded",
	"partially-refunded": "Partially refunded",
	failed: "Failed",
};

/**
 * One reason core recorded for putting a paid order on hold. A figure the
 * stored values can't give is null, and its line leaves that figure out.
 */
export type HoldReason =
	| { kind: "amount"; expected: Order["total"] | null; received: Order["total"] | null }
	| { kind: "currency"; expectedCurrency: string; receivedCurrency: string | null }
	| { kind: "oversold" }
	| { kind: "duplicate"; firstOrder: DuplicateOf | null };

/** The first order a late duplicate payment repeats, as the admin order route gives it. */
export interface DuplicateOf {
	id: string;
	orderNumber: string;
}

function nonEmptyString(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value : null;
}

function money(amount: unknown, currency: string | null): Order["total"] | null {
	return typeof amount === "number" && currency ? { amount, currency } : null;
}

/**
 * Why an on-hold order is held, from the flags `orders/create.ts` stores in
 * its metadata. Empty when the order isn't on hold or staff held it by hand.
 * Every recorded flag gives a line; a stored value that is missing or
 * unusable only drops that figure from the line.
 */
export function holdReasons(
	order: Pick<Order, "status" | "metadata">,
	duplicateOf?: DuplicateOf | null,
): HoldReason[] {
	if (order.status !== "on-hold") return [];
	const meta = order.metadata ?? {};
	const reasons: HoldReason[] = [];
	const expectedCurrency = nonEmptyString(meta.expectedCurrency);
	const receivedCurrency = nonEmptyString(meta.receivedCurrency);
	const currencyMismatch = meta.paymentCurrencyMismatch === true;
	if (meta.paymentAmountMismatch === true) {
		// The amount received is in the payment's own currency.
		const paidIn = currencyMismatch ? receivedCurrency : expectedCurrency;
		const expected = money(meta.expectedAmount, expectedCurrency);
		reasons.push({
			kind: "amount",
			expected,
			received: money(meta.receivedAmount, paidIn),
		});
	}
	if (currencyMismatch) {
		if (expectedCurrency) {
			reasons.push({ kind: "currency", expectedCurrency, receivedCurrency });
		} else if (!reasons.some((reason) => reason.kind === "amount")) {
			// Nothing usable to name: the general "doesn't match" line.
			reasons.push({ kind: "amount", expected: null, received: null });
		}
	}
	if (meta.stockOversold === true) reasons.push({ kind: "oversold" });
	if (nonEmptyString(meta.duplicateOfOrderId)) {
		// The route leaves `duplicateOf` out when the first order is gone.
		const firstOrder =
			duplicateOf && duplicateOf.id === meta.duplicateOfOrderId ? duplicateOf : null;
		reasons.push({ kind: "duplicate", firstOrder });
	}
	return reasons;
}

const CHECK_WITH_PROVIDER = "Check the payment with your provider before releasing this order.";

function HoldReasonLine({ reason }: { reason: HoldReason }) {
	switch (reason.kind) {
		case "amount":
			if (!reason.expected) {
				return <>The payment received doesn't match this order. {CHECK_WITH_PROVIDER}</>;
			}
			if (!reason.received) {
				return (
					<>
						The payment received doesn't match the order total (
						<MoneyDisplay value={reason.expected} />
						). {CHECK_WITH_PROVIDER}
					</>
				);
			}
			return (
				<>
					The payment received (<MoneyDisplay value={reason.received} />) doesn't match the order
					total (<MoneyDisplay value={reason.expected} />
					). {CHECK_WITH_PROVIDER}
				</>
			);
		case "currency":
			if (!reason.receivedCurrency) {
				return (
					<>
						The payment provider didn't say which currency this payment was made in. The order is in{" "}
						{reason.expectedCurrency}. {CHECK_WITH_PROVIDER}
					</>
				);
			}
			return (
				<>
					The payment was made in {reason.receivedCurrency}, but the order is in{" "}
					{reason.expectedCurrency}. {CHECK_WITH_PROVIDER}
				</>
			);
		case "oversold":
			return (
				<>
					Stock ran out before this payment arrived, so some or all of this order's stock wasn't
					taken. Add stock and set the order to Processing, or refund it.
				</>
			);
		case "duplicate":
			return (
				<>
					Duplicate payment of{" "}
					{reason.firstOrder ? (
						<>
							order{" "}
							<a href={`#/orders/${encodeURIComponent(reason.firstOrder.id)}`}>
								{reason.firstOrder.orderNumber}
							</a>
						</>
					) : (
						"an earlier order"
					)}
					: an earlier checkout from the same cart was paid after that order. Refund this order in
					full and turn on Restock items to put the stock back.
				</>
			);
		default: {
			// A new kind without a line here fails to compile.
			const _unhandled: never = reason;
			return null;
		}
	}
}

/** Tells staff what to check before releasing a held order. */
export function HoldReasonsNotice({
	order,
	duplicateOf,
}: {
	order: Pick<Order, "status" | "metadata">;
	duplicateOf?: DuplicateOf | null;
}) {
	const reasons = holdReasons(order, duplicateOf);
	if (reasons.length === 0) return null;
	return (
		<Alert type="warning" title="Why this order is on hold">
			{reasons.map((reason) => (
				<p key={reason.kind} style={{ margin: "4px 0 0" }}>
					<HoldReasonLine reason={reason} />
				</p>
			))}
		</Alert>
	);
}

function currentOrderId(): string | null {
	const hash = window.location.hash.replace(/^#/, "");
	const match = hash.match(/orders\/([^/?]+)/);
	return match?.[1] ?? null;
}

interface OrderDetail {
	order: Order;
	items: OrderItem[];
	refunds: Refund[];
	/** False for non-admins. Absent from older servers: treat as allowed. */
	canRefund?: boolean;
	/** A refund whose outcome isn't confirmed yet; no other refund until it is. */
	unconfirmedRefund?: UnconfirmedRefund | null;
	/** Set when this order is a late duplicate payment and the first order still exists. */
	duplicateOf?: DuplicateOf;
}

export function OrderDetailPage() {
	const api = usePluginAPI();
	const [id, setId] = useState<string | null>(() => currentOrderId());
	const [data, setData] = useState<OrderDetail | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);

	const reload = useCallback(async () => {
		if (!id) return;
		try {
			const fresh = await api.get<OrderDetail>(`admin/orders/item?id=${encodeURIComponent(id)}`);
			setData(fresh);
			setLoadError(null);
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : String(err));
		} finally {
			setLoading(false);
		}
	}, [api, id]);

	useEffect(() => {
		const onHash = () => setId(currentOrderId());
		window.addEventListener("hashchange", onHash);
		return () => window.removeEventListener("hashchange", onHash);
	}, []);

	useEffect(() => {
		if (!id) {
			setLoading(false);
			return;
		}
		setLoading(true);
		void reload();
	}, [id, reload]);

	if (!id) {
		return <Alert type="warning" title="No order selected" />;
	}
	if (loading) return <Loading />;
	if (loadError || !data) {
		return (
			<Alert type="error" title="Could not load order">
				{loadError ?? "Not found."}
			</Alert>
		);
	}

	const { order, items, refunds, canRefund, unconfirmedRefund, duplicateOf } = data;

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
			<BackToOrdersLink />
			<HoldReasonsNotice order={order} duplicateOf={duplicateOf} />
			<OrderHeader order={order} canMarkRefunded={canRefund !== false} onChanged={reload} />
			<DisputeCard order={order} />
			<ItemsCard items={items} />
			<FreeTrialCard order={order} />
			<SplitSettlementCard order={order} />
			{canRefund === false ? (
				<Card title="Issue refund">
					<Alert type="info" title="Admins only">
						Only an admin can issue refunds.
					</Alert>
				</Card>
			) : (
				<RefundCard
					// A new server-side hold (or its end) starts the card afresh.
					key={`${order.id}:${unconfirmedRefund?.refundRequestId ?? ""}`}
					order={order}
					items={items}
					unconfirmedRefund={unconfirmedRefund ?? null}
					onRefunded={reload}
				/>
			)}
			<RefundHistoryCard refunds={refunds} />
		</div>
	);
}

function BackToOrdersLink() {
	return (
		<div>
			<Button
				size="sm"
				variant="secondary"
				onClick={() => {
					// Clearing the hash lets OrdersPage re-mount the list view.
					if (window.location.hash) {
						history.replaceState(null, "", window.location.pathname + window.location.search);
						window.dispatchEvent(new HashChangeEvent("hashchange"));
					}
				}}
			>
				← Back to orders
			</Button>
		</div>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Header + status transitions
// ────────────────────────────────────────────────────────────────────────────

function OrderHeader({
	order,
	canMarkRefunded,
	onChanged,
}: {
	order: Order;
	/** False for non-admins: a refunded status should come from a real refund. */
	canMarkRefunded: boolean;
	onChanged: () => Promise<void> | void;
}) {
	const api = usePluginAPI();
	const [pending, setPending] = useState<OrderStatus | null>(null);

	const targets = (ALLOWED_TRANSITIONS[order.status] ?? []).filter(
		(s) => canMarkRefunded || (s !== "refunded" && s !== "partially-refunded"),
	);

	async function transition(next: OrderStatus): Promise<void> {
		const disputeWarning = completeWarning(order, next);
		if (disputeWarning) {
			const ok = await confirm({
				title: `Mark order ${order.orderNumber} as completed?`,
				description: disputeWarning,
				confirmLabel: "Mark completed",
				destructive: true,
			});
			if (!ok) return;
		}
		if (DESTRUCTIVE_STATUSES.has(next)) {
			const ok = await confirm({
				title: `Mark order ${order.orderNumber} as ${STATUS_LABEL[next].toLowerCase()}?`,
				description:
					next === "cancelled"
						? "Cancelling a paid order puts the units back in stock. It does not refund the customer. Issue a refund separately if required."
						: next === "refunded"
							? "This only updates the order status. Use the refund panel below to actually return funds."
							: "Marking failed is final for the customer facing status.",
				confirmLabel: STATUS_LABEL[next],
				destructive: true,
			});
			if (!ok) return;
		}
		setPending(next);
		try {
			await api.post(`admin/orders/status?id=${encodeURIComponent(order.id)}`, { status: next });
			toast.success(`Order moved to ${STATUS_LABEL[next].toLowerCase()}`);
			await onChanged();
		} catch (err) {
			toast.error(
				"Could not update order",
				err instanceof Error ? err.message : String(err),
			);
		} finally {
			setPending(null);
		}
	}

	const rowStyle: CSSProperties = {
		display: "flex",
		flexWrap: "wrap",
		gap: 12,
		alignItems: "center",
	};

	const shipTo = shipToLine(order.shippingAddress);

	return (
		<Card title={`Order ${order.orderNumber}`}>
			<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
				<div style={rowStyle}>
					<StatusBadge status={order.status} />
					<StatusBadge status={order.paymentStatus} />
					<span style={{ color: T.textMuted, fontSize: 13 }}>
						Placed {new Date(order.createdAt).toLocaleString()}
					</span>
				</div>
				<div style={rowStyle}>
					<span>
						<strong>Customer:</strong> {order.customerEmail}
					</span>
					{order.channel === "in_person" && (
						<span>
							<strong>Counter sale</strong> by {soldByLabel(order)}
						</span>
					)}
				</div>
				<OrderTotals order={order} />
				<div style={rowStyle}>
					<span>
						<strong>Paid:</strong> <MoneyDisplay value={order.paidTotal} />
					</span>
					<span>
						<strong>Refunded:</strong>{" "}
						<MoneyDisplay value={order.refundedTotal} />
					</span>
				</div>
				{order.pickup ? (
					<div style={{ fontSize: 13, color: T.text, whiteSpace: "pre-line" }}>
						<strong>Pickup{order.shippingMethodLabel ? ` · ${order.shippingMethodLabel}` : ""}:</strong>{" "}
						{order.pickup.location ?? "No location set on the pickup method"}
						{order.pickup.hours && <div>Hours: {order.pickup.hours}</div>}
					</div>
				) : shipTo ? (
					<div style={{ fontSize: 13, color: T.text }}>
						<strong>Ship to:</strong> {shipTo}
					</div>
				) : null}
				{targets.length > 0 && (
					<div style={{ ...rowStyle, marginTop: 4 }}>
						<span style={{ fontSize: 13, color: T.text }}>Move to:</span>
						{targets.map((t) => (
							<Button
								key={t}
								size="sm"
								variant={DESTRUCTIVE_STATUSES.has(t) ? "danger" : "secondary"}
								disabled={pending !== null}
								onClick={() => transition(t)}
							>
								{pending === t ? "Working…" : STATUS_LABEL[t]}
							</Button>
						))}
					</div>
				)}
			</div>
		</Card>
	);
}

/** The receipt email's rows (astro/order-total-rows.ts), then the total. */
export function OrderTotals({ order }: { order: Order }) {
	const row: CSSProperties = { display: "flex", justifyContent: "space-between", gap: 12 };
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 4, maxWidth: 360, fontSize: 13 }}>
			{orderTotalRows(order).map((line, i) => (
				<div key={`${i}-${line.label}`} style={row}>
					<span>{line.label}</span>
					<span>
						{line.deducted ? "−" : ""}
						<MoneyDisplay value={line.amount} />
					</span>
				</div>
			))}
			<div style={row}>
				<strong>Total</strong>
				<strong>
					<MoneyDisplay value={order.total} />
				</strong>
			</div>
		</div>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Items
// ────────────────────────────────────────────────────────────────────────────

export function ItemsCard({ items }: { items: OrderItem[] }) {
	return (
		<Card title="Items">
			{items.length === 0 ? (
				<EmptyState title="No items on this order" />
			) : (
				<Table<OrderItem>
					data={items}
					getRowKey={(i) => i.id}
					columns={[
						{
							key: "name",
							header: "Item",
							render: (i) => (
								<>
									<div>{i.name}</div>
									{optionsText(i.attributes) && <div>{optionsText(i.attributes)}</div>}
									<div style={{ fontSize: 12, color: T.textMuted }}>
										SKU {i.sku || "—"}
									</div>
								</>
							),
						},
						{
							key: "qty",
							header: "Qty",
							render: (i) => i.quantity,
						},
						{
							key: "unit",
							header: "Unit",
							render: (i) => <MoneyDisplay value={i.unitPrice} />,
						},
						{
							key: "total",
							header: "Total",
							render: (i) => <MoneyDisplay value={i.total} />,
						},
					]}
				/>
			)}
		</Card>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Free trial (card check)
// ────────────────────────────────────────────────────────────────────────────

/** The subset of a card-check trial's record (subscriptions/card-check) shown here. */
interface CardCheckView {
	reference: string;
	amount: number;
	currency: string;
	trialEndsAt: string;
	subscription: "pending" | "started" | "not_possible" | "failed";
	refund: "pending" | "requested" | "succeeded" | "failed";
	lastError?: string;
}

const CARD_CHECK_REFUND_LABEL: Record<CardCheckView["refund"], string> = {
	pending: "Not refunded yet; DashCommerce will retry",
	requested: "Refund requested",
	succeeded: "Refunded",
	failed: "Not refunded",
};

function FreeTrialCard({ order }: { order: Order }) {
	const check = order.metadata?.cardCheck as CardCheckView | undefined;
	if (!check || typeof check !== "object") return null;
	const amount = { amount: check.amount, currency: check.currency } as Order["total"];
	return (
		<Card title="Free trial">
			<p style={{ marginTop: 0 }}>
				Trial until {new Date(check.trialEndsAt).toLocaleDateString()}. The customer's card
				was checked with <MoneyDisplay value={amount} /> (reference {check.reference}), which
				is refunded and not counted as a payment.
			</p>
			<p>
				<strong>Card check:</strong> {CARD_CHECK_REFUND_LABEL[check.refund]}
			</p>
			{check.refund === "failed" && (
				<Alert type="error" title="Card check not refunded">
					Refund <MoneyDisplay value={amount} /> for reference {check.reference} from your
					payment provider's dashboard.
				</Alert>
			)}
			{check.subscription === "pending" && (
				<Alert type="warning" title="Trial not started yet">
					The payment provider hasn't set up the subscription yet. DashCommerce retries for
					three days.{check.lastError ? ` Last error: ${check.lastError}` : ""}
				</Alert>
			)}
			{check.subscription === "failed" && (
				<Alert type="error" title="Trial not started">
					The payment provider never set up the subscription, so the customer won't be
					billed. The card check was refunded unless shown otherwise above. Contact the
					customer.
				</Alert>
			)}
			{check.subscription === "not_possible" && (
				<Alert type="warning" title="Trial could not start">
					The customer's card can't be charged again, so no subscription was made and the
					order was cancelled.
				</Alert>
			)}
		</Card>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Disputes
// ────────────────────────────────────────────────────────────────────────────

const DISPUTE_LABEL: Record<OrderDispute["status"], string> = {
	open: "Open",
	won: "Won",
	lost: "Lost",
};

function formatDeadline(iso?: string): string {
	if (!iso) return "Not given";
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function DisputeCard({ order }: { order: Order }) {
	const disputes = order.disputes ?? [];
	if (disputes.length === 0) return null;
	const open = disputes.some((d) => d.status === "open");
	const lost = disputes.some((d) => d.status === "lost");
	const provider = disputes[0]?.providerLabel ?? disputes[0]?.providerId;
	const vendorShares =
		(order.vendorSplits?.length ?? 0) > 0 || (order.providerSplits?.allocations.length ?? 0) > 0;
	return (
		<Card title="Disputes">
			{open && (
				<Alert type="error" title="Don't ship until this is resolved">
					The customer disputed this payment. Answer it in the {provider} dashboard before the
					deadline, or the customer usually gets the money back.
				</Alert>
			)}
			{lost && vendorShares && (
				<Alert type="warning" title="Vendor shares were not taken back">
					This payment was split with vendors. The lost dispute took the whole amount back from the
					store, but the vendors keep the shares they were paid. DashCommerce doesn't recover them;
					settle it with the vendors yourself.
				</Alert>
			)}
			<Table<OrderDispute>
				data={disputes}
				getRowKey={(d) => `${d.providerId}:${d.providerDisputeId}`}
				columns={[
					{ key: "status", header: "Status", render: (d) => DISPUTE_LABEL[d.status] },
					{ key: "amount", header: "Amount", render: (d) => <MoneyDisplay value={d.amount} /> },
					{ key: "due", header: "Answer by", render: (d) => formatDeadline(d.dueAt) },
					{ key: "reason", header: "Reason", render: (d) => d.reason ?? "—" },
					{ key: "id", header: "Dispute", render: (d) => d.providerDisputeId },
				]}
			/>
		</Card>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Split settlement
// ────────────────────────────────────────────────────────────────────────────

function SplitSettlementCard({ order }: { order: Order }) {
	const split = order.providerSplits;
	if (!split) return null;
	return (
		<Card title="Split settlement">
			<p style={{ color: T.textMuted, marginTop: 0 }}>
				Reported by {split.providerId} when the payment was captured. This records what the
				provider says each account earned; it does not change the shares DashCommerce
				computed.
			</p>
			<Alert type="warning" title="Refunds on split payments">
				A refund comes out of the platform balance; vendor shares are not recovered
				automatically. If the provider cannot refund a split payment from DashCommerce, use
				its dashboard.
			</Alert>
			<Table<OrderProviderSplitAllocation>
				data={split.allocations}
				getRowKey={(a) => a.accountReference}
				columns={[
					{
						key: "vendor",
						header: "Vendor",
						render: (a) => a.vendorId ?? "Unmatched account",
					},
					{
						key: "account",
						header: "Account",
						render: (a) => a.accountReference,
					},
					{
						key: "amount",
						header: "Settled",
						render: (a) => <MoneyDisplay value={a.amount} />,
					},
				]}
			/>
			{split.platformRemainder && (
				<p style={{ marginBottom: 4 }}>
					<strong>Platform remainder:</strong>{" "}
					<MoneyDisplay value={split.platformRemainder} />
				</p>
			)}
			{split.providerFee && (
				<p style={{ marginBottom: 0 }}>
					<strong>Provider fee:</strong> <MoneyDisplay value={split.providerFee} />
				</p>
			)}
		</Card>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Refund panel
// ────────────────────────────────────────────────────────────────────────────

interface RefundAttempt {
	request: {
		amount: number;
		currency: string;
		reason?: string;
		restock?: boolean;
		refundRequestId: string;
	};
	providerPending: boolean;
}

/** The server's hold on a refund whose outcome isn't known (`REFUND_UNCONFIRMED`). */
interface UnconfirmedRefund {
	refundRequestId: string;
	amount: number;
	currency: string;
	reason?: string;
	restock?: boolean;
}

function attemptFromHold(hold: UnconfirmedRefund): RefundAttempt {
	return {
		request: {
			amount: hold.amount,
			currency: hold.currency,
			...(hold.reason ? { reason: hold.reason } : {}),
			...(hold.restock ? { restock: true } : {}),
			refundRequestId: hold.refundRequestId,
		},
		providerPending: false,
	};
}

/** The hold a 409 `REFUND_UNCONFIRMED` names, if its details are complete. */
export function holdFromError(err: AdminApiError): UnconfirmedRefund | null {
	const { refundRequestId, amount, currency, reason, restock } = err.details;
	if (typeof refundRequestId !== "string" || typeof amount !== "number") return null;
	if (typeof currency !== "string") return null;
	return {
		refundRequestId,
		amount,
		currency,
		...(typeof reason === "string" ? { reason } : {}),
		...(restock === true ? { restock: true } : {}),
	};
}

/**
 * How the card treats a failed refund request:
 * - "refused": the server says nothing was refunded;
 * - "not_sent": answered before anything reached the provider (bad input,
 *   no permission, no such order), so there's nothing to settle;
 * - "unconfirmed": anything else, including no answer at all, so the card
 *   stays locked to the same refund.
 */
export function refundFailure(err: unknown): "refused" | "not_sent" | "unconfirmed" {
	if (!(err instanceof AdminApiError)) return "unconfirmed";
	if (err.code === "REFUND_REFUSED") return "refused";
	if ([400, 403, 404].includes(err.status)) return "not_sent";
	return "unconfirmed";
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** "Refund refused: <reason>. Nothing was refunded." without a doubled full stop. */
export function refusedMessage(reason: string): string {
	return `${reason.trim().replace(/[.\s]+$/, "")}. Nothing was refunded.`;
}

export function RefundCard({
	order,
	items,
	unconfirmedRefund,
	onRefunded,
}: {
	order: Order;
	items: OrderItem[];
	unconfirmedRefund: UnconfirmedRefund | null;
	onRefunded: () => Promise<void> | void;
}) {
	const api = usePluginAPI();
	const remainingMinor = order.paidTotal.amount - order.refundedTotal.amount;
	const factor = minorUnitsFactor(order.currency);
	const remainingMajor = remainingMinor / factor;
	const decimalPlaces = Math.log10(factor);

	const [amountMajor, setAmountMajor] = useState<number | undefined>(
		unconfirmedRefund ? unconfirmedRefund.amount / factor : undefined,
	);
	const [reason, setReason] = useState(unconfirmedRefund?.reason ?? "");
	const [restock, setRestock] = useState(Boolean(unconfirmedRefund?.restock));
	const [pending, setPending] = useState(false);
	const [attempt, setAttempt] = useState<RefundAttempt | null>(() =>
		unconfirmedRefund ? attemptFromHold(unconfirmedRefund) : null,
	);
	const [refused, setRefused] = useState<string | null>(null);
	const submitting = useRef(false);
	const fieldsLocked = pending || attempt !== null;
	// Restock is offered only when the whole remaining balance is refunded:
	// the server restocks nothing on a partial refund without line quantities.
	const coversBalance = attempt
		? attempt.request.amount === remainingMinor
		: typeof amountMajor === "number" && Math.round(amountMajor * factor) >= remainingMinor;

	async function issueRefund(): Promise<void> {
		if (submitting.current) return;
		const amount = attempt?.request.amount ?? Math.round((amountMajor ?? 0) * factor);
		if (!Number.isSafeInteger(amount) || amount <= 0) {
			toast.error("Enter a positive refund amount");
			return;
		}
		if (!attempt && amount > remainingMinor) {
			toast.error(
				"Refund exceeds refundable balance",
				"Reduce the amount to the remaining balance.",
			);
			return;
		}

		submitting.current = true;
		setPending(true);
		setRefused(null);
		try {
			let activeAttempt = attempt;
			if (!activeAttempt) {
				const fullRefund = amount === remainingMinor;
				const ok = await confirm({
					title: fullRefund ? "Refund the remaining balance?" : "Issue partial refund?",
					description: `The payment provider will refund ${formatMoney({ amount, currency: order.currency })} to the customer. This cannot be undone.`,
					confirmLabel: "Issue refund",
					destructive: true,
				});
				if (!ok) return;
				activeAttempt = {
					request: {
						amount,
						currency: order.currency,
						reason: reason || undefined,
						restock: (restock && fullRefund) || undefined,
						refundRequestId: newRefundRequestId(),
					},
					providerPending: false,
				};
				setAttempt(activeAttempt);
			}

			const result = await api.post<{ refund: Refund }>(
				`admin/orders/refund?id=${encodeURIComponent(order.id)}`,
				activeAttempt.request,
			);
			if (result.refund?.status === "pending") {
				setAttempt({ ...activeAttempt, providerPending: true });
				toast.info("Refund is pending", "Check its status again for the provider’s final result.");
				return;
			}
			if (result.refund?.status === "failed") {
				toast.error(
					"Refund failed at the provider",
					"The order was not changed. Start a new attempt when you are ready.",
				);
			} else if (result.refund?.status === "succeeded") {
				toast.success(
					"Refund issued",
					`${formatMoney(result.refund.amount)} returned to customer.`,
				);
			} else {
				throw new Error("The refund response did not include a recognized status.");
			}
			setAmountMajor(undefined);
			setReason("");
			setRestock(false);
			setAttempt(null);
			await onRefunded();
		} catch (err) {
			const outcome = refundFailure(err);
			if (outcome === "refused") {
				// Nothing was refunded: unlock, keep the amount, and send the next
				// try under a new request id.
				setAttempt(null);
				setRefused(refusedMessage(errorMessage(err)));
				toast.error("Refund refused", errorMessage(err));
				return;
			}
			if (outcome === "not_sent") {
				setAttempt(null);
				toast.error("Refund not sent", errorMessage(err));
				return;
			}
			const hold =
				err instanceof AdminApiError && err.code === "REFUND_UNCONFIRMED"
					? holdFromError(err)
					: null;
			if (hold) {
				// Maybe another tab's refund: lock to whichever one the server holds.
				setAttempt(attemptFromHold(hold));
				setAmountMajor(hold.amount / factor);
				setReason(hold.reason ?? "");
				setRestock(Boolean(hold.restock));
			}
			// Anything else (no answer, a 5xx) is just as unknown: the attempt
			// stays locked so a retry checks the same refund.
			toast.info("Refund not confirmed", "Check its status before refunding again.");
		} finally {
			submitting.current = false;
			setPending(false);
		}
	}

	async function discardHold(): Promise<void> {
		if (!attempt || submitting.current) return;
		const held = attempt.request;
		const ok = await confirm({
			title: "Discard this refund hold?",
			description: `Check the payment provider’s dashboard first. If the refund of ${formatMoney({
				amount: held.amount,
				currency: held.currency,
			})} went through there, don’t issue it again. Discarding refunds nothing and undoes nothing: it only lets you issue a new refund.`,
			confirmLabel: "Discard hold",
			destructive: true,
		});
		if (!ok) return;
		submitting.current = true;
		setPending(true);
		try {
			await api.post(`admin/orders/refund-hold/discard?id=${encodeURIComponent(order.id)}`, {
				refundRequestId: held.refundRequestId,
			});
			setAttempt(null);
			setAmountMajor(undefined);
			setReason("");
			setRestock(false);
			toast.info("Refund hold discarded", "You can issue a new refund.");
			await onRefunded();
		} catch (err) {
			const hold =
				err instanceof AdminApiError && err.code === "REFUND_UNCONFIRMED"
					? holdFromError(err)
					: null;
			if (hold) {
				// The server now holds a different refund: lock to that one.
				setAttempt(attemptFromHold(hold));
				setAmountMajor(hold.amount / factor);
				setReason(hold.reason ?? "");
				setRestock(Boolean(hold.restock));
			}
			toast.error("Hold not discarded", errorMessage(err));
		} finally {
			submitting.current = false;
			setPending(false);
		}
	}

	return (
		<Card title="Issue refund">
			{remainingMinor <= 0 && !attempt ? (
				<Alert type="info" title="No refundable balance">
					This order has already been fully refunded or never captured
					payment.
				</Alert>
			) : (
				<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
					{refused && !attempt && (
						<Alert type="error" title="Refund refused">
							{refused}
						</Alert>
					)}
					{attempt && !pending && (
						<Alert
							type="info"
							title={attempt.providerPending ? "Refund pending" : "Refund not confirmed"}
						>
							{attempt.providerPending
								? "Check again for the provider’s final result."
								: `We couldn’t confirm whether the refund of ${formatMoney({
										amount: attempt.request.amount,
										currency: attempt.request.currency,
									})} went through. Check its status before refunding again.`}
						</Alert>
					)}
					<div style={{ fontSize: 13, color: T.text }}>
						Up to <MoneyDisplay value={{ ...order.paidTotal, amount: remainingMinor }} /> can
						still be refunded.
					</div>
					<div
						style={{
							display: "grid",
							gridTemplateColumns: "1fr 1fr",
							gap: 12,
						}}
					>
						<FormField label={`Amount (${order.currency})`} required>
							<NumberInput
								value={amountMajor}
								onChange={setAmountMajor}
								min={0}
								max={remainingMajor}
								step={1 / factor}
								placeholder={remainingMajor.toFixed(decimalPlaces)}
								disabled={fieldsLocked}
							/>
						</FormField>
						<FormField label="Reason" description="Optional, shown in refund history.">
							<Input
								value={reason}
								onChange={(e) => setReason(e.currentTarget.value)}
								placeholder="e.g. Damaged on arrival"
								disabled={fieldsLocked}
							/>
						</FormField>
					</div>
					{items.some((i) => !i.isDigital) && coversBalance && (
						<Toggle
							label="Restock items"
							checked={restock}
							onChange={setRestock}
							disabled={fieldsLocked}
						/>
					)}
					<div style={{ display: "flex", gap: 8 }}>
						<Button
							variant="danger"
							disabled={pending || (!attempt && !amountMajor)}
							onClick={issueRefund}
						>
							{pending ? "Checking refund…" : attempt ? "Check refund status" : "Issue refund"}
						</Button>
						<Button
							variant="secondary"
							disabled={fieldsLocked}
							onClick={() => setAmountMajor(remainingMajor)}
						>
							Fill remaining balance
						</Button>
						{attempt && !attempt.providerPending && (
							<Button variant="secondary" disabled={pending} onClick={discardHold}>
								Discard hold
							</Button>
						)}
					</div>
				</div>
			)}
		</Card>
	);
}

// ────────────────────────────────────────────────────────────────────────────
// Refund history
// ────────────────────────────────────────────────────────────────────────────

function RefundHistoryCard({ refunds }: { refunds: Refund[] }) {
	return (
		<Card title="Refund history">
			{refunds.length === 0 ? (
				<EmptyState title="No refunds issued yet" />
			) : (
				<Table<Refund>
					data={refunds}
					getRowKey={(r) => r.id}
					columns={[
						{
							key: "amt",
							header: "Amount",
							render: (r) => <MoneyDisplay value={r.amount} />,
						},
						{
							key: "reason",
							header: "Reason",
							render: (r) => r.reason ?? "—",
						},
						{
							key: "status",
							header: "Status",
							render: (r) => <StatusBadge status={r.status} />,
						},
						{
							key: "when",
							header: "When",
							render: (r) => new Date(r.createdAt).toLocaleString(),
						},
					]}
				/>
			)}
		</Card>
	);
}

/** Who made a counter sale: their stored name or email, never a raw user id. */
export function soldByLabel(order: Pick<Order, "soldByName">): string {
	return order.soldByName?.trim() || "a staff member";
}

/**
 * The "Ship to" line, or null when the order has no street or town (a
 * counter sale stores only the shop's country). The region is named
 * ("Nairobi City", not "30"); one the tables don't know shows as stored.
 */
export function shipToLine(
	address: Pick<Order["shippingAddress"], "line1" | "city" | "region" | "country"> | undefined,
): string | null {
	if (!address) return null;
	const line1 = address.line1?.trim() ?? "";
	const city = address.city?.trim() ?? "";
	if (!line1 && !city) return null;
	const code = address.region?.trim() ?? "";
	const region = code ? regionName(address.country, code) : "";
	return [line1, city, region, address.country]
		.filter((part) => part && part.trim() !== "")
		.join(", ");
}
