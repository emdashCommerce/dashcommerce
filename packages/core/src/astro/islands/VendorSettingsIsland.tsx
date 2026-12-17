import { type FormEvent, useEffect, useRef, useState } from "react";
import { COUNTRY_TABLE, getCountryName } from "../countries";
import { extractErrorMessage } from "../extract-error-message";
import { minorUnitsFactor } from "../minor-units";
import {
	COUPON_KINDS,
	type CouponDraft,
	type CouponKind,
	type RuleDraft,
	VENDOR_TOKEN_KEY,
	type VendorCoupon,
	type VendorSettings,
	countriesInOtherRules,
	couponPayload,
	couponState,
	describeCoupon,
	draftsToRules,
	emptyRuleDraft,
	payoutCountryOptions,
	payoutView,
	pickToken,
	rulesToDrafts,
	sellStatusLines,
} from "../vendor-settings";

/**
 * Vendor settings island: what a vendor reaches through the link the store
 * sends them (`/vendor/settings#token=…`).
 *
 * There is no vendor login. The token is read from the URL fragment once,
 * kept in `sessionStorage` (so the way back from Stripe's onboarding page,
 * which carries no token, still works in the same tab) and taken out of the
 * address bar at once. It is sent only as the `X-Vendor-Token` header to this
 * site's own vendor settings routes, without cookies.
 */

const API = "/_emdash/api/plugins/dashcommerce/vendor/settings";
const LINK_REFUSED = "This settings link is not valid or has expired. Ask the store for a new one.";

type Result<T> = { ok: true; data: T } | { ok: false; status: number; error: string };
type VendorRequest = <T>(path: string, body?: unknown) => Promise<Result<T>>;

interface SectionProps {
	settings: VendorSettings;
	request: VendorRequest;
	onChange: (patch: Partial<VendorSettings>) => void;
}

function asArray<T>(value: unknown): T[] {
	return Array.isArray(value) ? (value as T[]) : [];
}

export default function VendorSettingsIsland() {
	const tokenRef = useRef<string | null>(null);
	const [view, setView] = useState<"loading" | "refused" | "failed" | "ready">("loading");
	const [settings, setSettings] = useState<VendorSettings | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);

	function refuse() {
		tokenRef.current = null;
		try {
			window.sessionStorage.removeItem(VENDOR_TOKEN_KEY);
		} catch {
			// Storage is off; there is nothing kept to clear.
		}
		setSettings(null);
		setView("refused");
	}

	const request: VendorRequest = async (path, body) => {
		const token = tokenRef.current;
		if (!token) {
			refuse();
			return { ok: false, status: 401, error: LINK_REFUSED };
		}
		try {
			const res = await fetch(`${API}${path}`, {
				method: body === undefined ? "GET" : "POST",
				// The vendor is the header's and nothing else's: no cookie is sent.
				credentials: "omit",
				cache: "no-store",
				headers: {
					"X-Vendor-Token": token,
					...(body === undefined ? {} : { "Content-Type": "application/json" }),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});
			const data: unknown = await res.json().catch(() => null);
			if (res.status === 401) {
				refuse();
				return { ok: false, status: 401, error: LINK_REFUSED };
			}
			// A 2xx without a JSON object is not one of these routes' answers.
			if (!res.ok || typeof data !== "object" || data === null) {
				return {
					ok: false,
					status: res.status,
					error: extractErrorMessage(data, "Something went wrong. Try again."),
				};
			}
			return { ok: true, data: data as never };
		} catch (err) {
			return { ok: false, status: 0, error: extractErrorMessage(err, "Network error. Try again.") };
		}
	};

	async function load(): Promise<Result<VendorSettings>> {
		const res = await request<Partial<VendorSettings>>("");
		if (!res.ok) return res;
		const next: VendorSettings = {
			name: typeof res.data.name === "string" ? res.data.name : "",
			payoutCountry: typeof res.data.payoutCountry === "string" ? res.data.payoutCountry : null,
			hasPayoutAccount: res.data.hasPayoutAccount === true,
			sellBlock: typeof res.data.sellBlock === "string" ? res.data.sellBlock : null,
			shippingRules: asArray(res.data.shippingRules),
			coupons: asArray(res.data.coupons),
			currencies: asArray(res.data.currencies),
			payoutCountries: Array.isArray(res.data.payoutCountries) ? res.data.payoutCountries : null,
		};
		setSettings(next);
		setView("ready");
		return { ok: true, data: next };
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the page loads
	useEffect(() => {
		let stored: string | null = null;
		try {
			stored = window.sessionStorage.getItem(VENDOR_TOKEN_KEY);
		} catch {
			// Storage is off: the link still works for this page load.
		}
		const { token, fromHash } = pickToken(window.location.hash, stored);
		if (fromHash && token) {
			try {
				window.sessionStorage.setItem(VENDOR_TOKEN_KEY, token);
			} catch {
				// As above.
			}
			// Out of the address bar and the history entry before anything else runs.
			window.history.replaceState(
				window.history.state,
				"",
				window.location.pathname + window.location.search,
			);
		}
		tokenRef.current = token;
		if (!token) {
			refuse();
			return;
		}
		load().then((res) => {
			if (!res.ok && res.status !== 401) {
				setLoadError(res.error);
				setView("failed");
			}
		});
	}, []);

	if (view === "refused") return <p role="alert">{LINK_REFUSED}</p>;
	if (view === "failed") {
		return <p role="alert">{loadError ?? "Could not load your settings. Reload the page."}</p>;
	}
	if (view === "loading" || !settings) return <p>Loading your settings…</p>;

	const section: SectionProps = {
		settings,
		request,
		onChange: (patch) => setSettings((current) => (current ? { ...current, ...patch } : current)),
	};

	return (
		<section className="dc-vendor-settings">
			<h2>Your vendor settings</h2>

			<section className="dc-vendor-settings__section">
				<h3>Status</h3>
				<p>
					<strong>Vendor:</strong> {settings.name}
				</p>
				{sellStatusLines(settings.sellBlock, settings.shippingRules.length > 0).map((line) => (
					<p key={line}>{line}</p>
				))}
			</section>

			<Payouts {...section} reload={load} />
			<Shipping {...section} />
			<Coupons {...section} />

			<style>{`
				.dc-vendor-settings { color: var(--text, #111); max-width: 44rem; }
				.dc-vendor-settings h2, .dc-vendor-settings h3, .dc-vendor-settings legend { color: var(--text, #111); }
				.dc-vendor-settings__section { padding: 1rem 0; border-top: 1px solid var(--border-mid, #e4e4e7); }
				.dc-vendor-settings label { display: block; margin: 0.5rem 0; color: var(--text-mid, #444); font-size: 0.9em; }
				.dc-vendor-settings input:not([type="checkbox"]), .dc-vendor-settings select {
					display: block;
					margin-top: 0.25rem;
					padding: 0.45rem 0.6rem;
					width: 100%;
					max-width: 22rem;
					box-sizing: border-box;
					background: var(--surface, #fff);
					color: var(--text, #111);
					border: 1px solid var(--border-strong, #d4d4d8);
					border-radius: var(--radius, 4px);
					font: inherit;
				}
				.dc-vendor-settings button {
					min-height: 44px;
					margin: 0.5rem 0.5rem 0 0;
					padding: 0.6rem 1.25rem;
					background: var(--surface, #fff);
					color: var(--text, #111);
					border: 1px solid var(--border-strong, #d4d4d8);
					border-radius: var(--radius, 4px);
					cursor: pointer;
					font: inherit;
				}
				.dc-vendor-settings button[type="submit"] {
					background: var(--accent, var(--gold, #111));
					color: var(--accent-on, #fff);
					border-color: transparent;
					font-weight: 500;
				}
				.dc-vendor-settings button:disabled { opacity: 0.6; cursor: not-allowed; }
				.dc-vendor-settings fieldset { margin: 0.75rem 0; padding: 0.75rem; border: 1px solid var(--border-mid, #e4e4e7); border-radius: var(--radius, 4px); min-width: 0; }
				.dc-vendor-settings__countries { max-height: 14rem; overflow-y: auto; margin: 0.5rem 0; }
				.dc-vendor-settings__countries label { margin: 0.15rem 0; padding: 0.25rem 0; }
				.dc-vendor-settings__table { overflow-x: auto; }
				.dc-vendor-settings table { border-collapse: collapse; width: 100%; }
				.dc-vendor-settings th, .dc-vendor-settings td { text-align: left; padding: 0.4rem 0.75rem 0.4rem 0; border-bottom: 1px solid var(--border-mid, #e4e4e7); vertical-align: middle; }
				.dc-vendor-settings__error { color: var(--ember, #a00); margin: 0.5rem 0; }
				.dc-vendor-settings__ok { display: block; color: var(--text, #111); margin: 0.5rem 0; padding: 0.4rem 0.6rem; border: 1px solid var(--success, #b8d9bf); background: var(--success-bg, rgba(76, 175, 120, 0.08)); border-radius: var(--radius, 4px); }
			`}</style>
		</section>
	);
}

/** The line under a form: what went wrong, or that it worked. */
function Outcome({ error, ok }: { error: string | null; ok: string | null }) {
	if (error) {
		return (
			<p role="alert" className="dc-vendor-settings__error">
				{error}
			</p>
		);
	}
	if (ok) {
		return <output className="dc-vendor-settings__ok">{ok}</output>;
	}
	return null;
}

function Payouts({
	settings,
	request,
	onChange,
	reload,
}: SectionProps & { reload: () => Promise<Result<VendorSettings>> }) {
	const [country, setCountry] = useState(settings.payoutCountry ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [ok, setOk] = useState<string | null>(null);
	// Set once the server says the store, not the vendor, creates the account.
	const [storeSetsUp, setStoreSetsUp] = useState<string | null>(null);

	const view = payoutView(settings);
	const offered = payoutCountryOptions(settings.payoutCountries);
	const saved = settings.payoutCountry;
	const options =
		offered && saved && !offered.some((c) => c.code === saved)
			? [{ code: saved, name: getCountryName(saved) }, ...offered]
			: offered;

	async function run(action: () => Promise<void>) {
		setBusy(true);
		setError(null);
		setOk(null);
		try {
			await action();
		} finally {
			setBusy(false);
		}
	}

	function saveCountry(e: FormEvent) {
		e.preventDefault();
		run(async () => {
			const res = await request<{ payoutCountry: string }>("/payout-country", {
				payoutCountry: country,
			});
			if (!res.ok) return setError(res.error);
			onChange({ payoutCountry: res.data.payoutCountry });
			setCountry(res.data.payoutCountry);
			setOk("Payout country saved.");
		});
	}

	function startOnboarding() {
		run(async () => {
			const res = await request<{ url?: unknown }>("/onboarding-link", {});
			if (!res.ok) {
				if (res.status === 409) setStoreSetsUp(res.error);
				else setError(res.error);
				return;
			}
			const url = res.data.url;
			if (typeof url !== "string" || !url.startsWith("https://")) {
				return setError("Could not start payout onboarding. Try again later.");
			}
			window.location.assign(url);
		});
	}

	function retry() {
		run(async () => {
			const res = await reload();
			if (!res.ok && res.status !== 401) setError(res.error);
		});
	}

	return (
		<section className="dc-vendor-settings__section">
			<h3>Payouts</h3>
			{view.done && <p>Payouts are set up.</p>}
			{!view.chooseCountry && saved && (
				<p>
					<strong>Payout country:</strong> {getCountryName(saved)}
				</p>
			)}
			{!view.chooseCountry && !view.done && (
				<p>
					{saved
						? "Your payout account is not finished yet."
						: "Your payout account is not finished yet. Ask the store to finish it for you."}
				</p>
			)}
			{view.chooseCountry &&
				(options ? (
					<form onSubmit={saveCountry}>
						<label>
							Payout country
							<select
								required
								value={country}
								onChange={(e) => setCountry(e.currentTarget.value)}
								disabled={busy}
							>
								<option value="">Choose a country</option>
								{options.map((c) => (
									<option key={c.code} value={c.code}>
										{c.name}
									</option>
								))}
							</select>
						</label>
						<p>
							The country you are paid in. It cannot be changed once your payout account exists.
						</p>
						<button type="submit" disabled={busy || !country}>
							Save
						</button>
					</form>
				) : (
					<div>
						<p>
							We could not check which countries the store can pay in right now. Nothing is wrong
							with your link.
						</p>
						<button type="button" onClick={retry} disabled={busy}>
							Try again
						</button>
					</div>
				))}
			{view.onboarding &&
				(storeSetsUp ? (
					<p>{storeSetsUp}</p>
				) : (
					<div>
						<button
							type="button"
							onClick={startOnboarding}
							disabled={busy || (view.chooseCountry && country !== saved)}
						>
							{view.onboarding}
						</button>
						{view.chooseCountry && country !== saved && (
							<p>Save the payout country before you set up payouts.</p>
						)}
					</div>
				))}
			<Outcome error={error} ok={ok} />
		</section>
	);
}

function CountryChecklist({
	legend,
	selected,
	taken,
	disabled,
	onChange,
}: {
	legend: string;
	selected: string[];
	taken: Set<string>;
	disabled: boolean;
	onChange: (next: string[]) => void;
}) {
	const [query, setQuery] = useState("");
	const q = query.trim().toLowerCase();
	const chosen = new Set(selected);
	// A saved code the table does not name is still listed, so it is not lost on save.
	const unnamed = selected.filter((code) => !COUNTRY_TABLE.some((c) => c.code === code));
	const all = [...COUNTRY_TABLE, ...unnamed.map((code) => ({ code, name: code }))];
	const shown = all.filter(
		(c) =>
			chosen.has(c.code) || !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q,
	);

	return (
		<fieldset>
			<legend>{legend}</legend>
			<label>
				Search countries
				<input
					type="search"
					value={query}
					onChange={(e) => setQuery(e.currentTarget.value)}
					// Enter would otherwise submit the whole shipping form.
					onKeyDown={(e) => {
						if (e.key === "Enter") e.preventDefault();
					}}
					disabled={disabled}
				/>
			</label>
			<p>
				{selected.length === 0
					? "No country chosen yet."
					: `${selected.length} chosen. Chosen countries stay listed while you search.`}
			</p>
			<div className="dc-vendor-settings__countries">
				{shown.map((c) => {
					const inOther = taken.has(c.code) && !chosen.has(c.code);
					return (
						<label key={c.code}>
							<input
								type="checkbox"
								checked={chosen.has(c.code)}
								disabled={disabled || inOther}
								onChange={(e) =>
									onChange(
										e.currentTarget.checked
											? [...selected, c.code]
											: selected.filter((code) => code !== c.code),
									)
								}
							/>{" "}
							{c.name}
							{inOther ? " (in another rule)" : ""}
						</label>
					);
				})}
				{shown.length === 0 && <p>No country matches.</p>}
			</div>
		</fieldset>
	);
}

function Shipping({ settings, request, onChange }: SectionProps) {
	const { currencies } = settings;
	const [drafts, setDrafts] = useState<RuleDraft[]>(() =>
		rulesToDrafts(settings.shippingRules, currencies),
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [ok, setOk] = useState<string | null>(null);
	// Rules have no id of their own. Removing one remounts the rest, so no
	// rule keeps the search text of the rule that was above it.
	const [removals, setRemovals] = useState(0);

	function edit(index: number, patch: Partial<RuleDraft>) {
		setOk(null);
		setDrafts((current) => current.map((d, i) => (i === index ? { ...d, ...patch } : d)));
	}

	async function save(e: FormEvent) {
		e.preventDefault();
		setError(null);
		setOk(null);
		const parsed = draftsToRules(drafts, currencies);
		if ("error" in parsed) return setError(parsed.error);
		setBusy(true);
		try {
			const res = await request<{ shippingRules: VendorSettings["shippingRules"] }>(
				"/shipping-rules",
				{ shippingRules: parsed.rules },
			);
			if (!res.ok) return setError(res.error);
			const rules = asArray<VendorSettings["shippingRules"][number]>(res.data.shippingRules);
			onChange({ shippingRules: rules });
			setDrafts(rulesToDrafts(rules, currencies));
			setOk(
				rules.length === 0
					? "Shipping saved. You have no rules, so your physical products cannot be bought."
					: "Shipping saved.",
			);
		} finally {
			setBusy(false);
		}
	}

	return (
		<section className="dc-vendor-settings__section">
			<h3>Shipping</h3>
			<p>
				Each rule is a list of countries and one fee per order. A country in no rule is not shipped
				to. Leave a currency's fee empty if you do not ship in that currency; enter 0 for free
				shipping.
			</p>
			<form onSubmit={save}>
				{drafts.length === 0 && <p>You have no shipping rules yet.</p>}
				{drafts.map((draft, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: rules have no id; `removals` remounts them
					<fieldset key={`${removals}-${index}`}>
						<legend>Rule {index + 1}</legend>
						<CountryChecklist
							legend={`Countries for rule ${index + 1}`}
							selected={draft.countries}
							taken={countriesInOtherRules(drafts, index)}
							disabled={busy}
							onChange={(countries) => edit(index, { countries })}
						/>
						{currencies.map((currency) => (
							<label key={currency}>
								Fee per order in {currency}
								<input
									type="number"
									inputMode="decimal"
									min="0"
									step={1 / minorUnitsFactor(currency)}
									value={draft.fees[currency] ?? ""}
									onChange={(e) =>
										edit(index, { fees: { ...draft.fees, [currency]: e.currentTarget.value } })
									}
									disabled={busy}
								/>
							</label>
						))}
						<button
							type="button"
							onClick={() => {
								setOk(null);
								setRemovals((n) => n + 1);
								setDrafts((current) => current.filter((_, i) => i !== index));
							}}
							disabled={busy}
							aria-label={`Remove rule ${index + 1}`}
						>
							Remove
						</button>
					</fieldset>
				))}
				<button
					type="button"
					onClick={() => {
						setOk(null);
						setDrafts((current) => [...current, emptyRuleDraft(currencies)]);
					}}
					disabled={busy}
				>
					Add a rule
				</button>
				<button type="submit" disabled={busy}>
					{busy ? "Saving…" : "Save shipping"}
				</button>
			</form>
			<Outcome error={error} ok={ok} />
		</section>
	);
}

function Coupons({ settings, request, onChange }: SectionProps) {
	const { coupons, currencies } = settings;
	const blank: CouponDraft = {
		code: "",
		kind: "percent",
		value: "",
		currency: currencies[0] ?? "",
		startsAt: "",
		endsAt: "",
		usageLimit: "",
	};
	const [draft, setDraft] = useState<CouponDraft>(blank);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [ok, setOk] = useState<string | null>(null);

	function set(patch: Partial<CouponDraft>) {
		setOk(null);
		setDraft((current) => ({ ...current, ...patch }));
	}

	async function run(action: () => Promise<void>) {
		setBusy(true);
		setError(null);
		setOk(null);
		try {
			await action();
		} finally {
			setBusy(false);
		}
	}

	function create(e: FormEvent) {
		e.preventDefault();
		const built = couponPayload(draft, currencies);
		if ("error" in built) {
			setOk(null);
			return setError(built.error);
		}
		run(async () => {
			// A code somebody already uses comes back as a 409 with the server's own words.
			const res = await request<{ coupon: VendorCoupon }>("/coupons", built.payload);
			if (!res.ok) return setError(res.error);
			onChange({ coupons: [res.data.coupon, ...coupons] });
			setDraft(blank);
			setOk(`Coupon ${res.data.coupon.code} created.`);
		});
	}

	function setStatus(coupon: VendorCoupon, status: "active" | "inactive") {
		run(async () => {
			const res = await request<{ coupon: VendorCoupon }>("/coupon-status", {
				id: coupon.id,
				status,
			});
			if (!res.ok) return setError(res.error);
			onChange({ coupons: coupons.map((c) => (c.id === coupon.id ? res.data.coupon : c)) });
			setOk(`Coupon ${coupon.code} ${status === "active" ? "activated" : "deactivated"}.`);
		});
	}

	const fixedStep = draft.currency ? 1 / minorUnitsFactor(draft.currency) : 0.01;

	return (
		<section className="dc-vendor-settings__section">
			<h3>Coupons</h3>
			<p>Your coupons take money off your own items only, and you bear the discount.</p>
			{coupons.length === 0 ? (
				<p>You have no coupons yet.</p>
			) : (
				<div className="dc-vendor-settings__table">
					<table>
						<thead>
							<tr>
								<th scope="col">Code</th>
								<th scope="col">What it does</th>
								<th scope="col">Status</th>
								<th scope="col">Used</th>
								<th scope="col">Change</th>
							</tr>
						</thead>
						<tbody>
							{coupons.map((coupon) => (
								<tr key={coupon.id}>
									<th scope="row">{coupon.code}</th>
									<td>{describeCoupon(coupon)}</td>
									<td>{couponState(coupon)}</td>
									<td>
										{coupon.usageCount}
										{coupon.usageLimit !== undefined ? ` of ${coupon.usageLimit}` : ""}
									</td>
									<td>
										<button
											type="button"
											disabled={busy}
											onClick={() =>
												setStatus(coupon, coupon.status === "active" ? "inactive" : "active")
											}
											aria-label={`${coupon.status === "active" ? "Deactivate" : "Activate"} coupon ${coupon.code}`}
										>
											{coupon.status === "active" ? "Deactivate" : "Activate"}
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			<form onSubmit={create}>
				<h4>New coupon</h4>
				<label>
					Code
					<input
						type="text"
						required
						value={draft.code}
						onChange={(e) => set({ code: e.currentTarget.value })}
						disabled={busy}
						autoComplete="off"
					/>
				</label>
				<label>
					Type
					<select
						value={draft.kind}
						onChange={(e) => set({ kind: e.currentTarget.value as CouponKind, value: "" })}
						disabled={busy}
					>
						{COUPON_KINDS.map((k) => (
							<option key={k.kind} value={k.kind}>
								{k.label}
							</option>
						))}
					</select>
				</label>
				{draft.kind === "percent" && (
					<label>
						Percentage off
						<input
							type="number"
							inputMode="decimal"
							required
							min="0"
							max="100"
							step="any"
							value={draft.value}
							onChange={(e) => set({ value: e.currentTarget.value })}
							disabled={busy}
						/>
					</label>
				)}
				{draft.kind === "fixed" && (
					<>
						<label>
							Currency
							<select
								value={draft.currency}
								onChange={(e) => set({ currency: e.currentTarget.value })}
								disabled={busy}
							>
								{currencies.map((currency) => (
									<option key={currency} value={currency}>
										{currency}
									</option>
								))}
							</select>
						</label>
						<label>
							Amount off{draft.currency ? ` in ${draft.currency}` : ""}
							<input
								type="number"
								inputMode="decimal"
								required
								min="0"
								step={fixedStep}
								value={draft.value}
								onChange={(e) => set({ value: e.currentTarget.value })}
								disabled={busy}
							/>
						</label>
					</>
				)}
				<label>
					Start date (optional)
					<input
						type="date"
						value={draft.startsAt}
						onChange={(e) => set({ startsAt: e.currentTarget.value })}
						disabled={busy}
					/>
				</label>
				<label>
					End date (optional)
					<input
						type="date"
						value={draft.endsAt}
						onChange={(e) => set({ endsAt: e.currentTarget.value })}
						disabled={busy}
					/>
				</label>
				<label>
					Usage limit (optional)
					<input
						type="number"
						inputMode="numeric"
						min="1"
						step="1"
						value={draft.usageLimit}
						onChange={(e) => set({ usageLimit: e.currentTarget.value })}
						disabled={busy}
					/>
				</label>
				<button type="submit" disabled={busy}>
					{busy ? "Working…" : "Create coupon"}
				</button>
			</form>
			<Outcome error={error} ok={ok} />
		</section>
	);
}
