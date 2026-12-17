import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { T } from "../theme";

export interface TabItem<Id extends string> {
	id: Id;
	label: ReactNode;
}

/**
 * The admin's tab bar: arrow keys, Home and End move between tabs, and only
 * the open tab is in the Tab order. Pair each tab with a `TabPanel` that
 * shares its `idPrefix`.
 */
export function TabBar<Id extends string>({
	idPrefix,
	label,
	tabs,
	active,
	onSelect,
}: {
	idPrefix: string;
	label: string;
	tabs: ReadonlyArray<TabItem<Id>>;
	active: Id;
	onSelect: (tab: Id) => void;
}) {
	function onKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
		const i = tabs.findIndex((t) => t.id === active);
		const next =
			e.key === "ArrowRight"
				? (i + 1) % tabs.length
				: e.key === "ArrowLeft"
					? (i - 1 + tabs.length) % tabs.length
					: e.key === "Home"
						? 0
						: e.key === "End"
							? tabs.length - 1
							: -1;
		const target = tabs[next];
		if (!target) return;
		e.preventDefault();
		onSelect(target.id);
		e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
	}
	return (
		<div role="tablist" aria-label={label} onKeyDown={onKeyDown} style={barStyle}>
			{tabs.map((t) => {
				const selected = active === t.id;
				return (
					<button
						key={t.id}
						id={`${idPrefix}-tab-${t.id}`}
						type="button"
						role="tab"
						aria-selected={selected}
						aria-controls={`${idPrefix}-panel-${t.id}`}
						tabIndex={selected ? 0 : -1}
						onClick={() => onSelect(t.id)}
						style={{
							background: "none",
							border: 0,
							borderBottom: `2px solid ${selected ? T.accent : "transparent"}`,
							marginBottom: -1,
							padding: "8px 14px",
							color: selected ? T.textStrong : T.textMuted,
							fontWeight: selected ? 600 : 500,
							fontSize: "0.95em",
							cursor: "pointer",
						}}
					>
						{t.label}
					</button>
				);
			})}
		</div>
	);
}

/** One tab's content. Closed panels stay mounted, hidden, so their state survives a switch. */
export function TabPanel<Id extends string>({
	idPrefix,
	id,
	active,
	children,
}: {
	idPrefix: string;
	id: Id;
	active: Id;
	children: ReactNode;
}) {
	return (
		<div
			role="tabpanel"
			id={`${idPrefix}-panel-${id}`}
			aria-labelledby={`${idPrefix}-tab-${id}`}
			hidden={active !== id}
			style={active === id ? panelStyle : hiddenStyle}
		>
			{children}
		</div>
	);
}

/** The count of unsaved changes on a tab, drawn like the Settings tabs' mark. */
export function UnsavedMark({ count }: { count: number }) {
	if (count === 0) return null;
	return (
		<>
			<span
				data-mark="unsaved"
				aria-hidden="true"
				style={{
					marginLeft: 6,
					display: "inline-block",
					minWidth: 18,
					padding: "0 5px",
					borderRadius: 9,
					fontSize: "0.75em",
					lineHeight: "18px",
					fontWeight: 600,
					color: T.onFill,
					background: T.warning,
				}}
			>
				{count}
			</span>
			<span style={srOnly}>{` (${count} unsaved change${count === 1 ? "" : "s"})`}</span>
		</>
	);
}

const srOnly: CSSProperties = {
	position: "absolute",
	width: 1,
	height: 1,
	overflow: "hidden",
	clip: "rect(0 0 0 0)",
	whiteSpace: "nowrap",
};

const barStyle: CSSProperties = {
	display: "flex",
	gap: 4,
	flexWrap: "wrap",
	borderBottom: `1px solid ${T.border}`,
};

const panelStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 16 };
// An inline display beats the hidden attribute, so a closed panel says none itself.
const hiddenStyle: CSSProperties = { display: "none" };
