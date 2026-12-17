/**
 * Applications to sell, on the Vendors page: the operator approves (which
 * creates the vendor and emails their settings link), declines or deletes.
 */

import { useCallback, useEffect, useState } from "react";
import type { VendorApplication } from "../../types";
import { Alert, Button, Card, Combobox, Table, confirm, toast, usePluginAPI } from "../kit";
import { T } from "../theme";
import { EmptyState } from "../ui/EmptyState";
import { StatusBadge } from "../ui/StatusBadge";
import { applicationAge } from "../vendor-applications";

type Status = VendorApplication["status"];

/** What approval hands back: the settings link, in case it was not emailed. */
export interface ApprovedLink {
	vendorName: string;
	url: string;
	expiresAt: string;
	emailed: boolean;
}

const STATUS_OPTIONS: Array<{ value: Status; label: string }> = [
	{ value: "pending", label: "Waiting" },
	{ value: "approved", label: "Approved" },
	{ value: "declined", label: "Declined" },
];

export function VendorApplicationsCard({
	onApproved,
	onPendingCount,
}: {
	/** Told the number of pending applications after each load. */
	onPendingCount?: (pending: number) => void;
	/** After approval: the new vendor is listed, and its link is shown. */
	onApproved: (link: ApprovedLink) => Promise<void> | void;
}) {
	const api = usePluginAPI();
	const [status, setStatus] = useState<Status>("pending");
	const [items, setItems] = useState<VendorApplication[] | null>(null);
	const [pendingCount, setPendingCount] = useState(0);
	const [busy, setBusy] = useState<string | null>(null);
	const [expanded, setExpanded] = useState<Record<string, boolean>>({});
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const res = await api.get<{ items: VendorApplication[]; pending: number }>(
				"admin/vendor-applications",
				{ status },
			);
			setItems(res.items);
			setPendingCount(res.pending);
			onPendingCount?.(res.pending);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load applications");
		}
	}, [api, status, onPendingCount]);

	useEffect(() => {
		load();
	}, [load]);

	const act = async (id: string, run: () => Promise<void>) => {
		setBusy(id);
		try {
			await run();
			await load();
		} catch (err) {
			toast.error("That didn't work", err instanceof Error ? err.message : undefined);
		} finally {
			setBusy(null);
		}
	};

	const approve = (a: VendorApplication) =>
		act(a.id, async () => {
			const res = await api.post<Omit<ApprovedLink, "vendorName">>(
				"admin/vendor-applications/approve",
				{ id: a.id },
			);
			toast.success(`${a.shopName} is now a vendor`);
			await onApproved({ ...res, vendorName: a.shopName });
		});

	const decline = (a: VendorApplication) =>
		act(a.id, async () => {
			await api.post("admin/vendor-applications/decline", { id: a.id });
			toast.success(`Declined ${a.shopName}`);
		});

	const remove = async (a: VendorApplication) => {
		const ok = await confirm({
			title: `Delete ${a.shopName}'s application?`,
			description: `This can't be undone. ${a.email} will be able to apply again.`,
			confirmLabel: "Delete",
			destructive: true,
		});
		if (!ok) return;
		await act(a.id, async () => {
			await api.delete(`admin/vendor-applications/item?id=${encodeURIComponent(a.id)}`);
			toast.success("Application deleted");
		});
	};

	return (
		<Card title={pendingCount > 0 ? `Applications (${pendingCount})` : "Applications"}>
			<div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
				<Combobox
					value={status}
					onChange={(next) => setStatus((next as Status | null) ?? "pending")}
					options={STATUS_OPTIONS}
				/>
			</div>
			{error ? (
				<Alert type="error" title="Could not load applications">
					{error}
				</Alert>
			) : items === null ? null : items.length === 0 ? (
				<EmptyState
					title={status === "pending" ? "No applications waiting" : `No ${status} applications`}
					description="People apply from the Sell with us page on your storefront."
				/>
			) : (
				<Table<VendorApplication>
					data={items}
					getRowKey={(a) => a.id}
					columns={[
						{
							key: "shop",
							header: "Shop",
							render: (a) => (
								<div>
									<div style={{ fontWeight: 500 }}>{a.shopName}</div>
									<div style={{ color: T.textMuted, fontSize: "0.85em" }}>{a.email}</div>
									<div style={{ color: T.textMuted, fontSize: "0.85em" }}>
										{a.payoutCountry ?? "No country"} · {applicationAge(a.createdAt)}
									</div>
								</div>
							),
						},
						{
							key: "sells",
							header: "What they sell",
							render: (a) => (
								<div style={{ maxWidth: 420 }}>
									<div
										style={
											expanded[a.id]
												? { whiteSpace: "pre-wrap" }
												: {
														display: "-webkit-box",
														WebkitLineClamp: 3,
														WebkitBoxOrient: "vertical",
														overflow: "hidden",
													}
										}
									>
										{a.sells}
									</div>
									{a.sells.length > 160 && (
										<button
											type="button"
											onClick={() => setExpanded((e) => ({ ...e, [a.id]: !e[a.id] }))}
											style={{
												background: "none",
												border: 0,
												padding: 0,
												color: "inherit",
												textDecoration: "underline",
												cursor: "pointer",
												fontSize: "0.85em",
											}}
										>
											{expanded[a.id] ? "Less" : "More"}
										</button>
									)}
									<div style={{ marginTop: 4, fontSize: "0.85em", wordBreak: "break-all" }}>
										<a href={a.website} target="_blank" rel="noopener nofollow ugc noreferrer">
											{a.website}
										</a>
									</div>
								</div>
							),
						},
						{
							key: "status",
							header: "Status",
							render: (a) => (
								<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
									<StatusBadge status={a.status} />
									{a.status === "approved" && a.linkEmailed === false && (
										<span style={{ color: T.textMuted, fontSize: "0.8em" }}>Link not emailed</span>
									)}
								</div>
							),
						},
						{
							key: "actions",
							header: "",
							render: (a) => (
								<div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
									{a.status === "pending" && (
										<>
											<Button size="sm" disabled={busy === a.id} onClick={() => approve(a)}>
												Approve
											</Button>
											<Button size="sm" disabled={busy === a.id} onClick={() => decline(a)}>
												Decline
											</Button>
										</>
									)}
									{a.status !== "approved" && (
										<Button size="sm" disabled={busy === a.id} onClick={() => remove(a)}>
											Delete
										</Button>
									)}
								</div>
							),
						},
					]}
				/>
			)}
		</Card>
	);
}
