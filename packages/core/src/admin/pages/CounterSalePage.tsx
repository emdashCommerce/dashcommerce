/**
 * Counter sale — staff sell from the shop's products and stock in person.
 *
 * Staff add products (stock is held when the payment starts), choose how
 * the customer pays (a prompt on their phone, Pay on their phone — a QR
 * code or shared link to the provider's own payment page — or a card
 * terminal when the provider lists one) and wait. The page checks every few
 * seconds; the order is created through the same path as an online order.
 *
 * Only this screen saying Paid means paid. After a spell without use the
 * page closes the counter, so an unattended device can't sell under the
 * signed-in staff member's name.
 */

import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	AdminApiError,
	Alert,
	Button,
	Card,
	Input,
	Loading,
	Select,
	Table,
	confirm,
	usePluginAPI,
} from "../kit";
import { format as formatMoney, type Money } from "../../money";
import { type ShareInput, smsLink, whatsAppLink } from "../counter-share";
import { encodeQr, qrPath } from "../qr";
import { T } from "../theme";

const POLL_MS = 3000;
/** How often the page looks at the idle time. */
const IDLE_CHECK_MS = 10_000;

type Method = "phone" | "terminal" | "link";

const METHOD_LABELS: Record<Method, string> = {
	phone: "Phone (M-PESA prompt)",
	link: "Pay on their phone (QR code or link)",
	terminal: "Card terminal",
};

interface Setup {
	available: boolean;
	message?: string;
	providerLabel?: string;
	/** The currency the methods and terminals below are for. */
	currency: string;
	/** Turned on in Settings, taken by the provider and with products priced. */
	currencies?: string[];
	/** The shop's country, to read a national phone number for WhatsApp. */
	country?: string;
	methods: Method[];
	/** The methods a sale with a vendor's product may use. */
	splitMethods?: Method[];
	terminals: Array<{ id: string; name: string }>;
	terminalMessage?: string;
	/** Minutes without use before the counter closes. */
	idleMinutes?: number;
	shopName?: string;
}

interface ProductRow {
	productId: string;
	title: string;
	price: Money;
	stockQuantity: number | null;
	/** A vendor's product: only methods that split the payment can sell it. */
	vendor?: boolean;
}

interface Line extends ProductRow {
	quantity: number;
}

interface SaleState {
	orderDraftId: string;
	status: "pending" | "paid" | "failed";
	method: Method;
	amount: number;
	/** `link`, while it waits: the provider's payment page. */
	paymentUrl?: string;
	/** `link`: whether the link was emailed to the customer. */
	linkEmailed?: boolean;
	currency: string;
	failure?: "declined" | "timed_out";
	reason?: string;
	orderId?: string;
	orderNumber?: string;
}

/** HTTP status of a failed admin API call, when it has one. */
function errorStatus(err: unknown): number | undefined {
	return err instanceof AdminApiError ? err.status : undefined;
}

/** A 4xx other than 409/429 won't change by asking again. */
function isPermanent(err: unknown): boolean {
	const status = errorStatus(err);
	return status !== undefined && status >= 400 && status < 500 && status !== 409 && status !== 429;
}

/**
 * Keep checking while the customer may still pay: a pending sale, a
 * terminal sale that stopped waiting (a card can still be tapped late), or
 * a link that timed out (the customer may still pay on the page).
 */
function keepChecking(sale: SaleState): boolean {
	return (
		sale.status === "pending" ||
		(sale.status === "failed" &&
			(sale.method === "terminal" || (sale.method === "link" && sale.failure === "timed_out")))
	);
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function failureText(sale: SaleState): string {
	if (sale.failure === "timed_out") {
		return sale.method === "link"
			? "Timed out. The customer didn't pay in time."
			: "Timed out. The customer didn't approve in time.";
	}
	const where = sale.method === "phone" ? "Cancelled or declined on the phone" : "Cancelled or declined on the terminal";
	return sale.reason ? `${where}: ${sale.reason}` : `${where}.`;
}

/** What the product list says when it lists nothing: a prompt until staff type. */
export function noResultsMessage(query: string, currency: string): string {
	return query.trim() === "" ? "Type to find a product." : `No products priced in ${currency} match.`;
}

/** The notice staff see on every counter screen. */
export function PaidOnlyHere() {
	return (
		<Alert type="warning" title="Paid means this screen says Paid">
			A sale is paid only when this screen says Paid — never because of a customer's SMS or
			screenshot.
		</Alert>
	);
}

/** The payment link as a QR code, drawn here from the page's own code. */
export function PaymentQr({ url }: { url: string }) {
	const drawn = useMemo(() => {
		try {
			const code = encodeQr(url);
			return { path: qrPath(code), side: code.size + 8 };
		} catch {
			return null;
		}
	}, [url]);
	if (!drawn) {
		return <p style={{ color: T.textMuted }}>This link is too long for a QR code; share it instead.</p>;
	}
	return (
		<svg
			role="img"
			aria-label="QR code for the payment link"
			viewBox={`0 0 ${drawn.side} ${drawn.side}`}
			shapeRendering="crispEdges"
			style={{ width: "100%", maxWidth: 280, height: "auto", display: "block", background: T.qrLight }}
		>
			<rect width={drawn.side} height={drawn.side} fill={T.qrLight} />
			<path d={drawn.path} fill={T.qrDark} />
		</svg>
	);
}

/** A link styled as a secondary button (WhatsApp and SMS open their own apps). */
const LINK_BUTTON: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	justifyContent: "center",
	padding: "8px 14px",
	fontSize: "0.95em",
	fontWeight: 500,
	borderRadius: 6,
	border: `1px solid ${T.border}`,
	background: T.surfaceSunken,
	color: T.text,
	textDecoration: "none",
};

const LINK_INPUT_ID = "dc-counter-payment-link";

async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		const fallback = document.getElementById(LINK_INPUT_ID);
		if (!(fallback instanceof HTMLInputElement)) return false;
		fallback.focus();
		fallback.select();
		try {
			return document.execCommand("copy");
		} catch {
			return false;
		}
	}
}

export function ShareLink({ sale, share, email }: { sale: SaleState; share: ShareInput; email: string }) {
	const [copied, setCopied] = useState<"yes" | "no" | null>(null);
	return (
		<div style={{ display: "grid", gap: 12, marginTop: 12 }}>
			<p style={{ margin: 0 }}>
				Ask the customer to scan this with their phone's camera, then pay on the page that opens.
			</p>
			<PaymentQr url={share.url} />
			<Input
				id={LINK_INPUT_ID}
				label="Payment link"
				value={share.url}
				readOnly
				onFocus={(e) => e.currentTarget.select()}
			/>
			<div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
				<a style={LINK_BUTTON} href={whatsAppLink(share)} target="_blank" rel="noopener noreferrer">
					Share on WhatsApp
				</a>
				<a style={LINK_BUTTON} href={smsLink(share)}>
					Send by SMS
				</a>
				<Button
					onClick={async () => setCopied((await copyText(share.url)) ? "yes" : "no")}
				>
					Copy link
				</Button>
			</div>
			<output style={{ display: "block", margin: 0, color: T.textMuted, fontSize: 13 }}>
				{copied === "yes"
					? "Link copied."
					: copied === "no"
						? "Couldn't copy; select the link above and copy it."
						: "WhatsApp and SMS open on this device with the message ready; nothing is sent until you tap send."}
			</output>
			{sale.linkEmailed !== undefined && (
				<p style={{ margin: 0, color: T.textMuted, fontSize: 13 }}>
					{sale.linkEmailed
						? `The link was emailed to ${email || "the customer"}.`
						: "The link couldn't be emailed; share it another way."}
				</p>
			)}
		</div>
	);
}

/**
 * The currency picker: shown only when the counter can sell in more than one
 * currency, and locked once products are in the sale (they are priced in it).
 */
export function CurrencyChoice({
	currency,
	currencies,
	locked,
	onChange,
}: {
	currency: string;
	currencies: string[];
	locked: boolean;
	onChange: (currency: string) => void;
}) {
	if (currencies.length < 2) return null;
	return (
		<div style={{ marginBottom: 12 }}>
			<Select
				label="Currency"
				value={currency}
				options={currencies.map((c) => ({ value: c, label: c }))}
				onChange={(e) => onChange(e.currentTarget.value)}
				disabled={locked}
			/>
			{locked && (
				<p style={{ color: T.textMuted, fontSize: 13, margin: "4px 0 0" }}>
					Remove the products to sell in another currency.
				</p>
			)}
		</div>
	);
}

export function CounterSalePage() {
	const api = usePluginAPI();
	const [setup, setSetup] = useState<Setup | null>(null);
	const [setupError, setSetupError] = useState<string | null>(null);
	/** Counter sales are turned off in Settings. */
	const [counterOff, setCounterOff] = useState(false);

	const [query, setQuery] = useState("");
	// Bumped by New sale, so the list shows stock after the last sale.
	const [listVersion, setListVersion] = useState(0);
	const [results, setResults] = useState<ProductRow[]>([]);
	const [searching, setSearching] = useState(false);

	const [lines, setLines] = useState<Line[]>([]);
	const [method, setMethod] = useState<Method>("phone");
	const [phone, setPhone] = useState("");
	const [terminalId, setTerminalId] = useState("");
	const [email, setEmail] = useState("");
	const [customerPhone, setCustomerPhone] = useState("");

	const [sale, setSale] = useState<SaleState | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [saleError, setSaleError] = useState<string | null>(null);
	/** A failed attempt the staff member went back to change; the next payment retries it. */
	const [changedFrom, setChangedFrom] = useState<string | null>(null);
	const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** Bumped whenever checking stops, so an answer already on its way is ignored. */
	const pollGeneration = useRef(0);
	/** The counter closed after a spell without use. */
	const [closed, setClosed] = useState(false);
	const lastActivity = useRef(Date.now());

	/** The currency staff picked; the server answers with what it can sell in. */
	const [wantedCurrency, setWantedCurrency] = useState<string | undefined>(undefined);
	useEffect(() => {
		api
			.get<Setup>("admin/counter/setup", wantedCurrency ? { currency: wantedCurrency } : undefined)
			.then((s) => {
				setSetup(s);
				setResults([]);
				if (s.methods[0]) setMethod(s.methods[0]);
				if (s.terminals[0]) setTerminalId(s.terminals[0].id);
			})
			.catch((err) => {
				// The counter routes answer 404 while counter sales are off.
				if (errorStatus(err) === 404) setCounterOff(true);
				else setSetupError(errorText(err));
			});
	}, [api, wantedCurrency]);

	// Debounced product search, run again by New sale (listVersion).
	// biome-ignore lint/correctness/useExhaustiveDependencies: listVersion reloads the list after a sale
	useEffect(() => {
		if (!setup?.available) return;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			setSearching(true);
			api
				.get<{ items: ProductRow[] }>(
					"admin/counter/products",
					{ q: query.trim() || undefined, currency: setup.currency },
					{ signal: controller.signal },
				)
				.then((r) => setResults(r.items))
				.catch(() => undefined)
				.finally(() => setSearching(false));
		}, 250);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [api, query, setup, listVersion]);

	const stopPolling = useCallback(() => {
		if (pollTimer.current) clearTimeout(pollTimer.current);
		pollTimer.current = null;
		pollGeneration.current += 1;
	}, []);

	useEffect(() => stopPolling, [stopPolling]);

	// Close the counter after the set time without use: the sale on screen
	// and everything typed are cleared. A payment already started still
	// becomes an order if the customer pays.
	const idleMinutes = setup?.idleMinutes ?? 15;
	useEffect(() => {
		if (!setup?.available || closed) return;
		const touch = () => {
			lastActivity.current = Date.now();
		};
		const events = ["pointerdown", "keydown", "touchstart", "wheel"] as const;
		for (const e of events) window.addEventListener(e, touch, { passive: true });
		lastActivity.current = Date.now();
		const timer = setInterval(() => {
			if (Date.now() - lastActivity.current < idleMinutes * 60_000) return;
			stopPolling();
			setSale(null);
			setChangedFrom(null);
			setLines([]);
			setPhone("");
			setEmail("");
			setCustomerPhone("");
			setQuery("");
			setSaleError(null);
			setClosed(true);
		}, IDLE_CHECK_MS);
		return () => {
			for (const e of events) window.removeEventListener(e, touch);
			clearInterval(timer);
		};
	}, [setup, closed, idleMinutes, stopPolling]);

	// A vendor's product can be paid for only by a method that splits the payment.
	const hasVendorLine = lines.some((l) => l.vendor);
	const methods: Method[] = useMemo(() => {
		if (!setup) return [];
		return hasVendorLine ? (setup.splitMethods ?? []) : setup.methods;
	}, [setup, hasVendorLine]);
	useEffect(() => {
		if (methods.length > 0 && !methods.includes(method)) setMethod(methods[0] as Method);
	}, [methods, method]);

	const poll = useCallback(
		(orderDraftId: string) => {
			const generation = pollGeneration.current;
			pollTimer.current = setTimeout(async () => {
				try {
					const next = await api.get<SaleState>("admin/counter/status", { draft: orderDraftId });
					// Checking stopped (counter closed or a new sale) while this was on its way.
					if (generation !== pollGeneration.current) return;
					setSale(next);
					if (keepChecking(next)) poll(orderDraftId);
				} catch (err) {
					if (generation !== pollGeneration.current) return;
					if (isPermanent(err)) {
						setSaleError(`Stopped checking: ${errorText(err)}`);
						return;
					}
					// A dropped connection at the counter: keep checking.
					poll(orderDraftId);
				}
			}, POLL_MS);
		},
		[api],
	);

	function addProduct(row: ProductRow) {
		setLines((prev) => {
			const found = prev.find((l) => l.productId === row.productId);
			if (found) {
				return prev.map((l) => (l.productId === row.productId ? { ...l, quantity: l.quantity + 1 } : l));
			}
			return [...prev, { ...row, quantity: 1 }];
		});
	}

	function setQuantity(productId: string, quantity: number) {
		setLines((prev) =>
			quantity <= 0
				? prev.filter((l) => l.productId !== productId)
				: prev.map((l) => (l.productId === productId ? { ...l, quantity } : l)),
		);
	}

	async function takePayment() {
		setSaleError(null);
		setSubmitting(true);
		stopPolling();
		// Retry names the earlier attempt, so the server can check it was not
		// paid late before asking the customer again.
		const retryOf = sale?.status === "failed" ? sale.orderDraftId : (changedFrom ?? undefined);
		try {
			const started = await api.post<SaleState>("admin/counter/sale", {
				lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
				method:
					method === "phone"
						? { type: "phone", phone }
						: method === "link"
							? { type: "link" }
							: { type: "terminal", terminalId },
				currency: setup?.currency,
				...(email.trim() ? { customerEmail: email.trim() } : {}),
				...(method !== "phone" && customerPhone.trim()
					? { customerPhone: customerPhone.trim() }
					: {}),
				...(retryOf ? { retryOf } : {}),
			});
			setSale(started);
			setChangedFrom(null);
			if (keepChecking(started)) poll(started.orderDraftId);
		} catch (err) {
			setSaleError(errorText(err));
			if (retryOf && errorStatus(err) === 409) {
				// The earlier attempt was paid late, or is still waiting: show it.
				try {
					const earlier = await api.get<SaleState>("admin/counter/status", { draft: retryOf });
					setSale(earlier);
					if (keepChecking(earlier)) poll(retryOf);
				} catch {
					// Keep the error shown above.
				}
			} else if (sale && keepChecking(sale)) {
				poll(sale.orderDraftId);
			}
		} finally {
			setSubmitting(false);
		}
	}

	async function newSale() {
		if (sale && keepChecking(sale)) {
			const leave = await confirm({
				title: "Start a new sale?",
				description:
					sale.status === "pending"
						? "This payment is still waiting for the customer. If they pay, the order is still created and appears in Orders, but this page stops showing it."
						: "A card can still be tapped on the terminal for this sale. If it is, the order is still created and appears in Orders, but this page stops showing it.",
				confirmLabel: "New sale",
				cancelLabel: "Keep waiting",
			});
			if (!leave) return;
		}
		stopPolling();
		setSale(null);
		setChangedFrom(null);
		setLines([]);
		setPhone("");
		setEmail("");
		setCustomerPhone("");
		setSaleError(null);
		setListVersion((v) => v + 1);
	}

	if (counterOff) {
		return (
			<Card title="Counter sale">
				<Alert type="info" title="Counter sales are off">
					Sell in person from here once counter sales are on: an admin turns them on in{" "}
					<a href="./settings">Settings</a>.
				</Alert>
			</Card>
		);
	}
	if (setupError) {
		return (
			<Card title="Counter sale">
				<Alert type="error" title="Counter sales are unavailable">
					{setupError}
				</Alert>
			</Card>
		);
	}
	if (!setup) return <Loading />;
	if (closed) {
		return (
			<Card title="Counter sale">
				<Alert type="info" title="Counter closed">
					The counter closed after {idleMinutes} {idleMinutes === 1 ? "minute" : "minutes"} without
					use. Anything typed was cleared. A customer who still pays for an earlier sale gets
					their order; it appears in Orders.
				</Alert>
				<div style={{ marginTop: 12 }}>
					<Button
						variant="primary"
						onClick={() => {
							lastActivity.current = Date.now();
							setClosed(false);
						}}
					>
						Open the counter
					</Button>
				</div>
			</Card>
		);
	}
	if (!setup.available) {
		return (
			<Card title="Counter sale">
				<Alert type="info" title="Counter sales are off">
					{setup.message}
				</Alert>
			</Card>
		);
	}

	const currency = setup.currency;
	const subtotal = lines.reduce((sum, l) => sum + l.price.amount * l.quantity, 0);
	const canPay =
		lines.length > 0 &&
		!submitting &&
		methods.includes(method) &&
		(method === "phone" ? phone.trim().length >= 9 : method === "link" ? true : terminalId !== "");

	if (sale) {
		const total = { amount: sale.amount, currency: sale.currency };
		return (
			<Card title="Counter sale">
				<PaidOnlyHere />
				<p style={{ fontSize: "1.2em", margin: "12px 0" }}>{formatMoney(total)}</p>
				{sale.status === "pending" && (
					<Alert type="info" title="Waiting for the customer">
						{sale.method === "phone"
							? "Waiting for the customer to approve on their phone."
							: sale.method === "link"
								? "Waiting for the customer to pay on their phone."
								: "Waiting for the customer to pay on the terminal."}
					</Alert>
				)}
				{sale.status === "pending" && sale.method === "link" && sale.paymentUrl && (
					<ShareLink
						sale={sale}
						email={email.trim()}
						share={{
							url: sale.paymentUrl,
							total,
							shopName: setup.shopName ?? "",
							...(setup.country ? { country: setup.country } : {}),
							...(customerPhone.trim() ? { customerPhone: customerPhone.trim() } : {}),
						}}
					/>
				)}
				{sale.status === "paid" && (
					<Alert type="success" title={`Paid. Order ${sale.orderNumber ?? ""}`}>
						The order is in Orders as a counter sale.
					</Alert>
				)}
				{sale.status === "failed" && (
					<Alert type="error" title="Not paid">
						{failureText(sale)} The stock is no longer held.
						{sale.method === "terminal"
							? " Still checking in case the card is tapped late; check the terminal before you retry."
							: sale.method === "link" && sale.failure === "timed_out"
								? " Still checking in case the customer pays late; if they do, the order is still created."
								: ""}
					</Alert>
				)}
				<div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
					{sale.status === "failed" && (
						<Button variant="primary" onClick={takePayment} disabled={submitting}>
							Retry
						</Button>
					)}
					{sale.status === "failed" && (
						<Button
							onClick={() => {
								stopPolling();
								setChangedFrom(sale.orderDraftId);
								setSale(null);
							}}
						>
							Change the sale
						</Button>
					)}
					{sale.status === "paid" && sale.orderId && (
						<Button
							onClick={() => {
								window.location.href = `./orders#/orders/${sale.orderId}`;
							}}
						>
							View order
						</Button>
					)}
					<Button variant={sale.status === "paid" ? "primary" : "secondary"} onClick={newSale}>
						New sale
					</Button>
				</div>
				{saleError && (
					<div style={{ marginTop: 12 }}>
						<Alert type="error" title="Couldn't start the payment">
							{saleError}
						</Alert>
					</div>
				)}
			</Card>
		);
	}

	return (
		<div style={{ display: "grid", gap: 16 }}>
			<PaidOnlyHere />
			<Card title="Counter sale">
				<CurrencyChoice
					currency={currency}
					currencies={setup.currencies ?? []}
					locked={lines.length > 0}
					onChange={setWantedCurrency}
				/>
				<Input
					label="Find a product"
					placeholder="Product name"
					value={query}
					onChange={(e) => setQuery(e.currentTarget.value)}
				/>
				<div style={{ marginTop: 12 }}>
					{searching && results.length === 0 ? (
						<Loading label="Searching…" />
					) : results.length === 0 ? (
						<p style={{ color: T.textMuted }}>{noResultsMessage(query, currency)}</p>
					) : (
						<Table<ProductRow>
							data={results}
							getRowKey={(r) => r.productId}
							columns={[
								{
									key: "title",
									header: "Product",
									render: (r) => (r.vendor ? `${r.title} (vendor)` : r.title),
								},
								{ key: "price", header: "Price", render: (r) => formatMoney(r.price) },
								{
									key: "stock",
									header: "In stock",
									render: (r) => (r.stockQuantity === null ? "—" : String(r.stockQuantity)),
								},
								{
									key: "add",
									header: "",
									render: (r) => (
										<Button size="sm" onClick={() => addProduct(r)}>
											Add
										</Button>
									),
								},
							]}
						/>
					)}
				</div>
			</Card>

			<Card title="This sale">
				{lines.length === 0 ? (
					<p style={{ color: T.textMuted }}>Add products to start.</p>
				) : (
					<Table<Line>
						data={lines}
						getRowKey={(l) => l.productId}
						columns={[
							{ key: "title", header: "Product", render: (l) => l.title },
							{
								key: "qty",
								header: "Quantity",
								render: (l) => (
									<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
										<Button size="sm" aria-label={`One fewer ${l.title}`} onClick={() => setQuantity(l.productId, l.quantity - 1)}>
											−
										</Button>
										<span>{l.quantity}</span>
										<Button size="sm" aria-label={`One more ${l.title}`} onClick={() => setQuantity(l.productId, l.quantity + 1)}>
											+
										</Button>
									</div>
								),
							},
							{
								key: "total",
								header: "Line total",
								render: (l) => formatMoney({ amount: l.price.amount * l.quantity, currency }),
							},
						]}
					/>
				)}
				<p style={{ margin: "12px 0", fontWeight: 600 }}>
					Subtotal: {formatMoney({ amount: subtotal, currency })}
				</p>
				<p style={{ margin: "0 0 12px", color: T.textMuted, fontSize: 13 }}>
					Tax, if any, is added when the payment starts.
				</p>

				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
						gap: 12,
					}}
				>
					<Select
						label="Customer pays by"
						value={method}
						options={methods.map((m) => ({ value: m, label: METHOD_LABELS[m] }))}
						onChange={(e) => setMethod(e.currentTarget.value as Method)}
					/>
					{method === "link" ? (
						<Input
							label="Customer's phone number for WhatsApp or SMS (optional)"
							type="tel"
							inputMode="tel"
							placeholder="+254712345678"
							value={customerPhone}
							onChange={(e) => setCustomerPhone(e.currentTarget.value)}
						/>
					) : method === "phone" ? (
						<Input
							label="Customer's phone number"
							type="tel"
							inputMode="tel"
							placeholder="+254712345678"
							value={phone}
							onChange={(e) => setPhone(e.currentTarget.value)}
						/>
					) : (
						<>
							<Select
								label="Terminal"
								value={terminalId}
								options={setup.terminals.map((t) => ({ value: t.id, label: t.name }))}
								onChange={(e) => setTerminalId(e.currentTarget.value)}
							/>
							<Input
								label="Customer's phone number (optional)"
								type="tel"
								inputMode="tel"
								placeholder="+254712345678"
								value={customerPhone}
								onChange={(e) => setCustomerPhone(e.currentTarget.value)}
							/>
						</>
					)}
					<Input
						label="Customer's email for the receipt (optional)"
						type="email"
						value={email}
						onChange={(e) => setEmail(e.currentTarget.value)}
					/>
					{!email.trim() && (
						<p style={{ color: T.textMuted, fontSize: 13, margin: 0 }}>
							Without an email the sale is recorded as a walk-in customer and no receipt is sent.
						</p>
					)}
				</div>
				{hasVendorLine && (
					<p style={{ color: T.textMuted, fontSize: 13 }}>
						{methods.length > 0
							? "This sale has a vendor's product, so only payment methods that pay the vendor their share are offered."
							: "This sale has a vendor's product, which can't be paid for at the counter; sell it online."}
					</p>
				)}
				{setup.terminalMessage && (
					<p style={{ color: T.textMuted, fontSize: 13 }}>{setup.terminalMessage}</p>
				)}
				{saleError && (
					<div style={{ marginTop: 12 }}>
						<Alert type="error" title="Couldn't start the payment">
							{saleError}
						</Alert>
					</div>
				)}
				<div style={{ marginTop: 12 }}>
					<Button variant="primary" onClick={takePayment} disabled={!canPay}>
						{submitting ? "Starting…" : "Take payment"}
					</Button>
				</div>
			</Card>
		</div>
	);
}
