import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { AccountAddress, AccountMe } from "../account";
import { COUNTRY_TABLE } from "../countries";
import { extractErrorMessage } from "../extract-error-message";
import { nameWithOptions } from "../item-options";

/**
 * The buyer's store account. Signed out: a form that emails a sign-in
 * link. Signed in: orders, downloads, subscriptions, addresses, profile.
 * The page passes `me` from the server so there is no signed-out flash.
 */

const API = "/_emdash/api/plugins/dashcommerce";

interface Money {
	currency: string;
	amount: number;
}
interface OrderRow {
	id: string;
	orderNumber: string;
	status: string;
	total: Money;
	createdAt: string;
}
interface DownloadRow {
	productTitle: string;
	fileName: string;
	url: string;
	usesLeft: number;
	expiresAt: string;
}
interface SubscriptionRow {
	id: string;
	status: string;
	renewalAmount?: Money;
	unitAmount: Money;
	currentPeriodEnd: string;
	cancelAtPeriodEnd: boolean;
	/** Signed link to the subscription's own page; null once cancelled. */
	manageUrl?: string | null;
}

export interface AccountIslandProps {
	me: AccountMe | null;
	/** Shown above the sign-in form, e.g. after a used-up link. */
	notice?: string;
}

function formatMoney(m: Money): string {
	try {
		const f = new Intl.NumberFormat(undefined, { style: "currency", currency: m.currency });
		return f.format(m.amount / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
	} catch {
		return `${m.currency} ${m.amount}`;
	}
}

const day = (iso: string) =>
	new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

async function api<T>(route: string, body?: unknown): Promise<T> {
	const res = await fetch(`${API}/${route}`, {
		method: body === undefined ? "GET" : "POST",
		credentials: "include",
		headers: body === undefined ? undefined : { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const data = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) throw new Error(extractErrorMessage(data, `Something went wrong (${res.status}).`));
	return data;
}

function SignInForm({ notice }: { notice?: string }) {
	const [email, setEmail] = useState("");
	const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(
		notice ? { text: notice, error: true } : null,
	);
	const [busy, setBusy] = useState(false);
	async function submit(e: FormEvent) {
		e.preventDefault();
		if (!email.trim()) return setStatus({ text: "Enter your email.", error: true });
		setBusy(true);
		try {
			await api("account/sign-in-link", { email });
			setStatus({ text: "Check your email for a sign-in link." });
		} catch (err) {
			setStatus({ text: (err as Error).message, error: true });
		} finally {
			setBusy(false);
		}
	}
	return (
		<section className="lookup">
			<h2>Sign in</h2>
			<p>
				Enter the email you shop with. We'll send you a link that signs you in, no password needed.
			</p>
			<form className="portal-form" onSubmit={submit} noValidate>
				<label className="portal-label">
					<span>Email</span>
					<input
						type="email"
						name="email"
						required
						autoComplete="email"
						placeholder="you@example.com"
						value={email}
						onChange={(e) => setEmail(e.currentTarget.value)}
					/>
				</label>
				<button type="submit" className="acc-cta acc-cta--primary" disabled={busy}>
					{busy ? "Sending…" : "Email me a sign-in link"}
				</button>
				<p className={`portal-status${status?.error ? " is-error" : ""}`} role="status">
					{status?.text ?? ""}
				</p>
			</form>
		</section>
	);
}

function useList<T>(route: string) {
	const [items, setItems] = useState<T[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		api<{ items: T[] }>(route)
			.then((r) => setItems(r.items))
			.catch((e: Error) => setError(e.message));
	}, [route]);
	return { items, error };
}

export interface OrderItemRow {
	name: string;
	attributes?: Record<string, string>;
	quantity: number;
	total: Money;
}

export function OrderItems({ items }: { items: OrderItemRow[] }) {
	return (
		<ul className="acc-list">
			{items.map((it, i) => (
				<li key={`${it.name}-${i}`}>
					{nameWithOptions(it)} × {it.quantity} · {formatMoney(it.total)}
				</li>
			))}
		</ul>
	);
}

function OrderLine({ order }: { order: OrderRow }) {
	const [items, setItems] = useState<OrderItemRow[] | null>(null);
	const [open, setOpen] = useState(false);
	function toggle() {
		setOpen((o) => !o);
		if (!items) {
			api<{ items: OrderItemRow[] }>(`account/order?id=${encodeURIComponent(order.id)}`)
				.then((r) => setItems(r.items))
				.catch(() => setItems([]));
		}
	}
	return (
		<li>
			<strong>{order.orderNumber}</strong> · {day(order.createdAt)} · {order.status} ·{" "}
			{formatMoney(order.total)}
			<button type="button" className="acc-link" aria-expanded={open} onClick={toggle}>
				{open ? "Hide" : "Details"}
			</button>
			{open && (items ? <OrderItems items={items} /> : <p>Loading…</p>)}
		</li>
	);
}

function Orders() {
	const [items, setItems] = useState<OrderRow[] | null>(null);
	const [cursor, setCursor] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const load = useCallback((after: string | null) => {
		api<{ items: OrderRow[]; cursor: string | null }>(
			`account/orders${after ? `?cursor=${encodeURIComponent(after)}` : ""}`,
		)
			.then((r) => {
				setItems((prev) => [...(after ? (prev ?? []) : []), ...r.items]);
				setCursor(r.cursor);
			})
			.catch((e: Error) => setError(e.message));
	}, []);
	useEffect(() => load(null), [load]);
	return (
		<section className="lookup">
			<h2>Orders</h2>
			{error && <p className="portal-status is-error">{error}</p>}
			{items === null && !error && <p>Loading…</p>}
			{items?.length === 0 && <p>No orders yet.</p>}
			{items && items.length > 0 && (
				<ul className="acc-list">
					{items.map((o) => (
						<OrderLine key={o.id} order={o} />
					))}
				</ul>
			)}
			{cursor && (
				<button type="button" className="acc-link" onClick={() => load(cursor)}>
					Show older orders
				</button>
			)}
		</section>
	);
}

function Downloads() {
	const { items, error } = useList<DownloadRow>("account/downloads");
	return (
		<section className="lookup">
			<h2>Downloads</h2>
			{error && <p className="portal-status is-error">{error}</p>}
			{items?.length === 0 && <p>No downloads.</p>}
			{items && items.length > 0 && (
				<ul className="acc-list">
					{items.map((d) => (
						<li key={d.url}>
							<a href={d.url}>
								{d.productTitle} — {d.fileName}
							</a>{" "}
							· {d.usesLeft} {d.usesLeft === 1 ? "download" : "downloads"} left · until{" "}
							{day(d.expiresAt)}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function Subscriptions() {
	const { items, error } = useList<SubscriptionRow>("account/subscriptions");
	return (
		<section className="lookup">
			<h2>Subscriptions</h2>
			{error && <p className="portal-status is-error">{error}</p>}
			{items?.length === 0 && <p>No subscriptions.</p>}
			{items && items.length > 0 && (
				<ul className="acc-list">
					{items.map((s) => (
						<li key={s.id}>
							{formatMoney(s.renewalAmount ?? s.unitAmount)} · {s.status} ·{" "}
							{s.cancelAtPeriodEnd ? "ends" : "renews"} {day(s.currentPeriodEnd)}
							{s.manageUrl && (
								<>
									{" ·"}
									<a className="acc-link" href={s.manageUrl}>
										Manage
									</a>
								</>
							)}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

const EMPTY_ADDRESS = {
	firstName: "",
	lastName: "",
	line1: "",
	line2: "",
	city: "",
	region: "",
	postalCode: "",
	country: "",
};

function Addresses({ me }: { me: AccountMe }) {
	const [addresses, setAddresses] = useState<AccountAddress[]>(me.addresses);
	const [defaultId, setDefaultId] = useState(me.defaultShippingAddressId);
	const [draft, setDraft] = useState(EMPTY_ADDRESS);
	/** The address being edited, or null when the form adds a new one. */
	const [editing, setEditing] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	function edit(a: AccountAddress) {
		setEditing(a.id);
		setDraft({ ...EMPTY_ADDRESS, ...a, line2: a.line2 ?? "" });
	}
	async function add(e: FormEvent) {
		e.preventDefault();
		try {
			const makeDefault = addresses.length === 0;
			const r = await api<{ address: AccountAddress }>("account/addresses", {
				...(editing ? { id: editing } : {}),
				address: draft,
				makeDefault,
			});
			setAddresses((list) =>
				editing ? list.map((x) => (x.id === editing ? r.address : x)) : [...list, r.address],
			);
			if (makeDefault) setDefaultId(r.address.id);
			setEditing(null);
			setDraft(EMPTY_ADDRESS);
			setStatus(null);
		} catch (err) {
			setStatus((err as Error).message);
		}
	}
	async function remove(id: string) {
		try {
			await api("account/addresses/delete", { id });
			setAddresses((a) => a.filter((x) => x.id !== id));
			if (defaultId === id) setDefaultId(null);
		} catch (err) {
			setStatus((err as Error).message);
		}
	}
	async function makeDefault(a: AccountAddress) {
		try {
			const { id, ...address } = a;
			await api("account/addresses", { id, address, makeDefault: true });
			setDefaultId(id);
		} catch (err) {
			setStatus((err as Error).message);
		}
	}
	const field = (k: keyof typeof EMPTY_ADDRESS, label: string, required = false) => (
		<label className="portal-label">
			<span>{label}</span>
			<input
				required={required}
				value={draft[k]}
				onChange={(e) => {
					const value = e.currentTarget.value;
					setDraft((d) => ({ ...d, [k]: value }));
				}}
			/>
		</label>
	);
	return (
		<section className="lookup">
			<h2>Addresses</h2>
			{addresses.length === 0 && <p>No saved addresses.</p>}
			<ul className="acc-list">
				{addresses.map((a) => (
					<li key={a.id}>
						{a.firstName} {a.lastName}, {a.line1}, {a.city} {a.postalCode}, {a.country}
						{a.id === defaultId ? (
							" · default"
						) : (
							<button type="button" className="acc-link" onClick={() => makeDefault(a)}>
								Make default
							</button>
						)}
						<button type="button" className="acc-link" onClick={() => edit(a)}>
							Edit
						</button>
						<button type="button" className="acc-link" onClick={() => remove(a.id)}>
							Remove
						</button>
					</li>
				))}
			</ul>
			<form className="portal-form" onSubmit={add}>
				{field("firstName", "First name", true)}
				{field("lastName", "Last name", true)}
				{field("line1", "Address", true)}
				{field("line2", "Apartment, suite (optional)")}
				{field("city", "City", true)}
				{field("region", "Region / state")}
				{field("postalCode", "Postal code")}
				<label className="portal-label">
					<span>Country</span>
					<select
						required
						value={draft.country}
						onChange={(e) => {
							const country = e.currentTarget.value;
							setDraft((d) => ({ ...d, country }));
						}}
					>
						<option value="">Choose…</option>
						{COUNTRY_TABLE.map((c) => (
							<option key={c.code} value={c.code}>
								{c.name}
							</option>
						))}
					</select>
				</label>
				<button type="submit" className="acc-cta acc-cta--primary">
					{editing ? "Save changes" : "Save address"}
				</button>
				{editing && (
					<button
						type="button"
						className="acc-link"
						onClick={() => {
							setEditing(null);
							setDraft(EMPTY_ADDRESS);
						}}
					>
						Cancel
					</button>
				)}
				{status && <p className="portal-status is-error">{status}</p>}
			</form>
		</section>
	);
}

function Profile({ me }: { me: AccountMe }) {
	const [firstName, setFirstName] = useState(me.firstName ?? "");
	const [lastName, setLastName] = useState(me.lastName ?? "");
	const [marketing, setMarketing] = useState(me.acceptsMarketing);
	const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
	async function save(e: FormEvent) {
		e.preventDefault();
		try {
			await api("account/profile", { firstName, lastName, acceptsMarketing: marketing });
			setStatus({ text: "Saved." });
		} catch (err) {
			setStatus({ text: (err as Error).message, error: true });
		}
	}
	return (
		<section className="lookup">
			<h2>Profile</h2>
			<form className="portal-form" onSubmit={save}>
				<label className="portal-label">
					<span>First name</span>
					<input value={firstName} onChange={(e) => setFirstName(e.currentTarget.value)} />
				</label>
				<label className="portal-label">
					<span>Last name</span>
					<input value={lastName} onChange={(e) => setLastName(e.currentTarget.value)} />
				</label>
				<label>
					<input
						type="checkbox"
						checked={marketing}
						onChange={(e) => setMarketing(e.currentTarget.checked)}
					/>{" "}
					Email me news and offers
				</label>
				<button type="submit" className="acc-cta acc-cta--primary">
					Save
				</button>
				<p className={`portal-status${status?.error ? " is-error" : ""}`} role="status">
					{status?.text ?? ""}
				</p>
			</form>
		</section>
	);
}

function BillingButton() {
	const [status, setStatus] = useState<string | null>(null);
	async function open() {
		try {
			const { url } = await api<{ url: string }>("account/portal", {});
			window.location.assign(url);
		} catch (err) {
			setStatus((err as Error).message);
		}
	}
	return (
		<>
			<button type="button" className="acc-cta acc-cta--primary" onClick={open}>
				Billing &amp; cards
			</button>
			{status && <p className="portal-status is-error">{status}</p>}
		</>
	);
}

export default function AccountIsland({ me, notice }: AccountIslandProps) {
	if (!me) return <SignInForm notice={notice} />;
	return (
		<div className="acc-account">
			<p className="lead">
				Signed in as <strong>{me.email}</strong>
			</p>
			<div className="acc-actions">
				<BillingButton />
				<form method="post" action="/account/sign-out">
					<button type="submit" className="acc-link">
						Sign out
					</button>
				</form>
			</div>
			<Orders />
			<Downloads />
			<Subscriptions />
			<Addresses me={me} />
			<Profile me={me} />
		</div>
	);
}
