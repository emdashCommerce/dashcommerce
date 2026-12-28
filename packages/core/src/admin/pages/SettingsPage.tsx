/**
 * DashCommerce admin settings page.
 *
 * Source of truth for field validation is server-side:
 * `packages/core/src/settings/schema.ts` is imported both here (for inline
 * constraints) and by the admin API POST handler (for rejection). The UI
 * never invents its own rules.
 *
 * Secrets arrive from the GET endpoint under `_secrets` as
 * `{ isSet, hint }` — the form renders them as placeholders and only
 * sends a new value when the operator actually types one.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CheckoutMode, TaxMode, VendorApplicationMode } from "../../settings/schema";
import { MARKETPLACE_EXTENSIONS, MarketplaceLink } from "../MarketplaceLink";
import {
	Alert,
	Button,
	Card,
	Combobox,
	FormField,
	Input,
	Loading,
	MultiSelect,
	NumberInput,
	Select,
	Toggle,
	countryOptions,
	currencyOptions,
	toast,
	usePluginAPI,
} from "../kit";
import { T } from "../theme";
import { TabBar } from "../ui/Tabs";
import { APPLICATION_MODE_LABELS } from "../vendor-applications";
import { ProviderCards } from "./ProviderCards";

type Group =
	| "store"
	| "provider"
	| "reviews"
	| "downloads"
	| "marketing"
	| "accounts"
	| "connect"
	| "vendors"
	| "stripe"
	| "extensions"
	| "counter";

interface GroupSpec {
	id: Group;
	title: string;
	description?: string;
}

const GROUPS: GroupSpec[] = [
	{
		id: "store",
		title: "Store",
		description:
			"Where the shop is based and the currencies it sells in. Only enabled currencies can be used at checkout.",
	},
	{
		id: "provider",
		title: "Payment provider",
		description: "Who takes payment at checkout.",
	},
	{
		id: "stripe",
		title: "Stripe",
		description: "API keys used for charges, refunds, and webhook verification.",
	},
	{
		id: "counter",
		title: "Counter sales",
		description:
			"Let editors and admins sell in person from Counter sale. Off until you turn it on.",
	},
	{
		id: "reviews",
		title: "Reviews",
		description: "Moderation defaults for customer product reviews.",
	},
	{
		id: "downloads",
		title: "Digital downloads",
		description:
			"Controls how long signed download URLs stay valid and how many times each link can be used.",
	},
	{
		id: "accounts",
		title: "Customer accounts",
		description: "Buyers sign in with a link sent to their email. No passwords.",
	},
	{
		id: "marketing",
		title: "Marketing",
		description: "Abandoned-cart cadence and recovery token lifetime.",
	},
	{
		id: "connect",
		title: "Multi-vendor marketplace (Stripe Connect)",
		description:
			"Enable to onboard vendors and split payouts on each sale. Disable to run as a single seller.",
	},
	{
		id: "vendors",
		title: "New vendors",
		description: "How sellers join from the Sell with us page.",
	},
	{
		id: "extensions",
		title: "Extensions",
		description:
			"Shared secret for sibling plugins such as print-on-demand. They send it as X-DashCommerce-Extension-Secret. EmDash plugins cannot call each other in-process.",
	},
];

export type SettingsTab =
	| "general"
	| "payments"
	| "counter"
	| "connect"
	| "reviews"
	| "downloads"
	| "marketing";

/** Tabs in order, each holding one or more of the groups above. */
export const TABS: Array<{ id: SettingsTab; label: string; groups: Group[] }> = [
	{ id: "general", label: "General", groups: ["store", "accounts"] },
	{ id: "payments", label: "Payments", groups: ["provider", "stripe", "extensions"] },
	{ id: "counter", label: "Counter sales", groups: ["counter"] },
	{ id: "connect", label: "Multi-vendor", groups: ["connect", "vendors"] },
	{ id: "reviews", label: "Reviews", groups: ["reviews"] },
	{ id: "downloads", label: "Downloads", groups: ["downloads"] },
	{ id: "marketing", label: "Marketing", groups: ["marketing"] },
];

const GENERAL_KEYS = new Set([
	"storeCountry",
	"enabledCurrencies",
	"defaultCurrency",
	"currencyByCountry",
	"customerAccountsEnabled",
]);

/**
 * The tab a setting key is edited on. Stripe and provider credential keys
 * (`<providerId>SecretKey`, …) are dynamic, so they fall through to Payments.
 */
export function tabForKey(key: string): SettingsTab {
	if (GENERAL_KEYS.has(key)) return "general";
	if (key.startsWith("counter") || key === "storeEmail") return "counter";
	if (
		key.startsWith("connect") ||
		key.startsWith("stripeConnect") ||
		key === "vendorApplications"
	) {
		return "connect";
	}
	if (key.startsWith("reviews")) return "reviews";
	if (key.startsWith("download")) return "downloads";
	if (key.startsWith("abandonedCart")) return "marketing";
	return "payments";
}

/**
 * Whether the store takes vendor applications, so the "New vendors" setting
 * matters: the same rule as `isMarketplace` in vendors/readiness.ts.
 */
export function vendorSignupShown(activeProviderId: string, connectEnabled: boolean): boolean {
	return activeProviderId !== "stripe" || connectEnabled;
}

export interface TabMark {
	unsaved: number;
	errors: number;
}

/** Unsaved changes and errors per tab, so nothing on a hidden tab goes unseen. */
export function tabMarks(
	dirtyKeys: readonly string[],
	errorKeys: readonly string[],
): Record<SettingsTab, TabMark> {
	const marks = Object.fromEntries(TABS.map((t) => [t.id, { unsaved: 0, errors: 0 }])) as Record<
		SettingsTab,
		TabMark
	>;
	for (const key of dirtyKeys) marks[tabForKey(key)].unsaved++;
	for (const key of errorKeys) marks[tabForKey(key)].errors++;
	return marks;
}

interface SettingsShape {
	defaultCurrency: string | null;
	storeCountry: string | null;
	enabledCurrencies: string[] | null;
	currencyByCountry: Record<string, string> | null;
	taxMode: TaxMode | null;
	flatTaxRatePercent: number | null;
	taxAppliesToShipping: boolean | null;
	pricesIncludeTax: boolean | null;
	reviewsRequireApproval: boolean | null;
	reviewsRequirePurchase: boolean | null;
	customerAccountsEnabled: boolean | null;
	downloadTokenTtlHours: number | null;
	downloadMaxUses: number | null;
	downloadGrantExpiryDays: number | null;
	abandonedCartDelayHours: number | null;
	abandonedCartTokenTtlDays: number | null;
	connectEnabled: boolean | null;
	connectPlatformFeePercent: number | null;
	vendorApplications: VendorApplicationMode | null;
	// Secrets are never sent down (server omits them), but the draft
	// accepts strings when the operator types a new value to commit.
	stripeSecretKey: string | null;
	stripePublishableKey: string | null;
	stripeWebhookSecret: string | null;
	stripeConnectWebhookSecret: string | null;
	extensionSecret: string | null;
	checkoutMode: CheckoutMode | null;
	paymentProvider: string | null;
	counterSalesEnabled: boolean | null;
	counterIdleMinutes: number | null;
	storeEmail: string | null;
	_secrets: Record<string, SecretMeta>;
	/** Registered providers, Stripe first. Absent from older servers. */
	_providers?: ProviderRow[];
	/** False for non-admins. Absent from older servers: treat as allowed. */
	_canManagePayments?: boolean;
	/** Whether EmDash has an email provider. Absent from older servers. */
	_emailConfigured?: boolean;
}

interface SecretMeta {
	isSet: boolean;
	hint: string | null;
}

interface CredentialField {
	label?: string;
	prefixes?: string[];
	help?: string;
}

interface ProviderRow {
	id: string;
	label: string;
	description?: string | null;
	logo?: string | null;
	brandColour?: string | null;
	credentialFields?: {
		secretKey?: CredentialField;
		webhookSecret?: CredentialField;
		publicKey?: CredentialField;
	};
	canCheckConnection?: boolean;
	secrets?: {
		secretKey: SecretMeta;
		webhookSecret: SecretMeta;
		/** Present only when the provider declares a public key. */
		publicKey?: SecretMeta;
	};
	/** Absent from servers before on-page checkout: treat as hosted only. */
	checkoutStyles?: Array<"hosted" | "on_page">;
}

/**
 * Fixed settings, plus `<providerId>SecretKey` / `<providerId>WebhookSecret` /
 * `<providerId>PublicKey` for registered non-Stripe providers.
 */
type Draft = Partial<Omit<SettingsShape, "_secrets" | "_providers">> & {
	[providerCredential: string]: unknown;
};

/**
 * A saved value by key. Provider credential keys are not part of the fixed
 * shape (secrets never come down), so they read as undefined.
 */
function savedValue(saved: SettingsShape | null, key: PropertyKey): unknown {
	return (saved as Record<PropertyKey, unknown> | null)?.[key];
}

function isEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return false;
		return a.every((v, i) => isEqual(v, b[i]));
	}
	if (a && b && typeof a === "object" && typeof b === "object") {
		const ka = Object.keys(a);
		const kb = Object.keys(b);
		return (
			ka.length === kb.length &&
			ka.every((k) => isEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
		);
	}
	return false;
}

export function SettingsPage() {
	const api = usePluginAPI();
	const [saved, setSaved] = useState<SettingsShape | null>(null);
	const [draft, setDraft] = useState<Draft>({});
	const [saving, setSaving] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [errors, setErrors] = useState<Record<string, string>>({});
	const touched = useRef(new Set<keyof Draft>());
	const [tab, setTab] = useState<SettingsTab>("general");

	const reload = useCallback(async () => {
		setLoadError(null);
		try {
			const s = await api.get<SettingsShape>("admin/settings");
			setSaved(s);
			setDraft({});
			setErrors({});
			touched.current.clear();
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : "Failed to load settings");
		}
	}, [api]);

	useEffect(() => {
		reload();
	}, [reload]);

	const effective = useCallback(
		<K extends keyof Draft>(key: K): Draft[K] | undefined => {
			if (key in draft) return draft[key];
			return savedValue(saved, key) as Draft[K] | undefined;
		},
		[draft, saved],
	);

	function setField<K extends keyof Draft>(key: K, value: Draft[K]): void {
		const baseline = savedValue(saved, key);
		const nextDraft: Draft = { ...draft };
		if (isEqual(value, baseline)) {
			delete nextDraft[key];
			touched.current.delete(key);
		} else {
			nextDraft[key] = value;
			touched.current.add(key);
		}
		setDraft(nextDraft);
		setErrors((e) => {
			if (!(key in e)) return e;
			const copy = { ...e };
			delete copy[key as string];
			return copy;
		});
	}

	const dirtyKeys = useMemo(() => Object.keys(draft) as Array<keyof Draft>, [draft]);
	const isDirty = dirtyKeys.length > 0;

	async function saveAll(): Promise<void> {
		if (!isDirty) return;
		setSaving(true);
		setErrors({});
		try {
			const payload: Record<string, unknown> = {};
			for (const key of dirtyKeys) {
				payload[key as string] = draft[key];
			}
			await api.post("admin/settings", payload);
			await reload();
			toast.success("Settings saved");
		} catch (err) {
			if (err && typeof err === "object" && "body" in err) {
				const body = (err as { body?: unknown }).body as
					| { errors?: Record<string, string>; error?: string }
					| undefined;
				if (body?.errors) {
					setErrors(body.errors);
					// Show the first tab with an error unless the open one has one.
					const errorTabs = Object.keys(body.errors).map(tabForKey);
					const [firstErrorTab] = errorTabs;
					if (firstErrorTab && !errorTabs.includes(tab)) setTab(firstErrorTab);
					toast.error("Some fields need attention", "Review the highlighted inputs.");
					return;
				}
				if (body?.error) {
					toast.error("Save failed", body.error);
					return;
				}
			}
			toast.error("Save failed", err instanceof Error ? err.message : "Unknown error");
		} finally {
			setSaving(false);
		}
	}

	function discardAll(): void {
		setDraft({});
		setErrors({});
		touched.current.clear();
	}

	if (loadError) {
		return (
			<Card title="Settings">
				<Alert type="error" title="Could not load settings">
					{loadError}
				</Alert>
				<Button variant="primary" onClick={reload}>
					Retry
				</Button>
			</Card>
		);
	}
	if (!saved) return <Loading />;

	const connectEnabled = !!effective("connectEnabled");
	const enabledCurrencies = (effective("enabledCurrencies") as string[] | null | undefined) ?? [];

	const showProviderPicker = (saved._providers?.length ?? 0) > 1;
	// With a choice of providers, a new store starts with none selected;
	// one with Stripe keys already saved has Stripe selected. A Stripe-only
	// store keeps Stripe, as before.
	const selectedProviderId = selectedProvider(saved, draft, showProviderPicker);
	const activeProviderId = selectedProviderId ?? "stripe";
	const activeProvider = saved._providers?.find((p) => p.id === activeProviderId);
	const needsStripeKey = selectedProviderId === "stripe" && !saved._secrets?.stripeSecretKey?.isSet;
	const needsProviderKey =
		selectedProviderId !== null &&
		selectedProviderId !== "stripe" &&
		activeProvider?.secrets?.secretKey.isSet === false;
	const needsProviderChoice = selectedProviderId === null;
	const stripeActive = selectedProviderId === "stripe";
	const stripeKeysSaved =
		!!saved._secrets?.stripeSecretKey?.isSet || !!saved._secrets?.stripeWebhookSecret?.isSet;

	/**
	 * With another provider active, Stripe-only cards step back: Stripe shows
	 * only while its keys are saved (earlier Stripe orders may still need
	 * refunds and webhooks), and Connect only if it is already switched on.
	 */
	function groupView(group: GroupSpec): GroupSpec | null {
		if (group.id === "provider") return showProviderPicker ? group : null;
		if (group.id === "vendors") {
			return vendorSignupShown(activeProviderId, connectEnabled) ? group : null;
		}
		if (stripeActive) return group;
		// Nothing chosen yet: no provider-specific cards until the merchant picks.
		if (
			needsProviderChoice &&
			(group.id === "stripe" || (group.id === "connect" && !connectEnabled))
		) {
			return null;
		}
		if (group.id === "stripe") {
			return stripeKeysSaved
				? {
						...group,
						title: "Stripe (not active)",
						description:
							"Kept so earlier Stripe orders can still be refunded and their webhooks verified. Remove the keys once no Stripe orders need them.",
					}
				: null;
		}
		if (group.id === "connect" && !connectEnabled) return null;
		return group;
	}
	const visibleGroups = GROUPS.map(groupView).filter((g): g is GroupSpec => g !== null);
	const visibleTabs = TABS.filter((t) => visibleGroups.some((g) => t.groups.includes(g.id)));
	// A tab can disappear (say, Multi-vendor when another provider is picked).
	const activeTab = visibleTabs.some((t) => t.id === tab) ? tab : "general";
	const marks = tabMarks(dirtyKeys as string[], Object.keys(errors));
	const goToPayments = (
		<>
			{" "}
			{activeTab !== "payments" && (
				<Button variant="secondary" onClick={() => setTab("payments")}>
					Go to Payments
				</Button>
			)}
		</>
	);

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 16, paddingBottom: 80 }}>
			{needsStripeKey && (
				<Alert type="warning" title="Finish setup">
					Add a Stripe secret key under Payments to start accepting payments. Test keys start with{" "}
					<code>sk_test_</code>. Grab them at{" "}
					<a href="https://dashboard.stripe.com/test/apikeys" target="_blank" rel="noreferrer">
						dashboard.stripe.com/test/apikeys
					</a>
					.{goToPayments}
				</Alert>
			)}

			{needsProviderChoice && (
				<Alert type="warning" title="Payments aren't set up yet">
					Choose a payment provider under Payments. Customers can't check out until one is set up.
					{goToPayments}
				</Alert>
			)}

			{needsProviderKey && activeProvider && (
				<Alert type="warning" title="Finish setup">
					Add your {activeProvider.label} secret key under Payments to start accepting payments.
					{goToPayments}
				</Alert>
			)}

			<SettingsTabBar tabs={visibleTabs} active={activeTab} marks={marks} onSelect={setTab} />

			<div
				role="tabpanel"
				id={`dc-settings-panel-${activeTab}`}
				aria-labelledby={`dc-settings-tab-${activeTab}`}
				style={{ display: "flex", flexDirection: "column", gap: 16 }}
			>
				{activeTab === "general" && (
					<Alert type="info" title="Tax settings live in Tax">
						Tax mode and rates are configured on the dedicated Tax page to keep flat-rate, table,
						and Stripe Tax controls in one place.
					</Alert>
				)}

				{visibleGroups
					.filter((group) => TABS.find((t) => t.id === activeTab)?.groups.includes(group.id))
					.map((group) => (
						<Card key={group.id} title={group.title}>
							{group.description && (
								<p
									style={{
										color: T.textMuted,
										margin: "0 0 0.75rem",
										fontSize: "0.9em",
									}}
								>
									{group.description}
								</p>
							)}
							{isPaymentGroup(group.id) && saved._canManagePayments === false && (
								<Alert type="info" title="Admins only">
									Only an admin can change payment settings.
								</Alert>
							)}
							{group.id === "counter" && saved._canManagePayments === false && (
								<Alert type="info" title="Admins only">
									Only an admin can change counter sale settings.
								</Alert>
							)}
							{group.id === "connect" && saved._canManagePayments === false && (
								<Alert type="info" title="Admins only">
									Only an admin can change vendor payout settings.
								</Alert>
							)}
							{group.id === "extensions" && saved._canManagePayments === false && (
								<Alert type="info" title="Admins only">
									Only an admin can change the extension secret.
								</Alert>
							)}
							<GroupBody
								group={group.id}
								saved={saved}
								draft={draft}
								errors={errors}
								enabledCurrencies={enabledCurrencies}
								connectEnabled={connectEnabled}
								stripeActive={stripeActive}
								setField={setField}
								disabled={
									saving ||
									((isPaymentGroup(group.id) ||
										group.id === "counter" ||
										group.id === "connect" ||
										group.id === "extensions") &&
										saved._canManagePayments === false)
								}
							/>
						</Card>
					))}
			</div>

			<StickyBar
				isDirty={isDirty}
				dirtyCount={dirtyKeys.length}
				saving={saving}
				onSave={saveAll}
				onDiscard={discardAll}
			/>
		</div>
	);
}

/**
 * Countries and the currency their visitors start in. Adding a country
 * replaces nothing: a country already listed can't be picked again.
 */
function StartingCurrencyList({
	value,
	enabledCurrencies,
	onChange,
	disabled,
}: {
	value: Record<string, string>;
	enabledCurrencies: string[];
	onChange: (next: Record<string, string>) => void;
	disabled?: boolean;
}) {
	const [country, setCountry] = useState<string | null>(null);
	const [currency, setCurrency] = useState<string | null>(null);
	const countries = useMemo(() => countryOptions(), []);
	const names = useMemo(() => new Map(countries.map((o) => [o.value, o.label])), [countries]);
	const available = countries.map((o) => (o.value in value ? { ...o, disabled: true } : o));
	const row = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" } as const;

	function add(): void {
		if (!country || !currency) return;
		onChange({ ...value, [country]: currency });
		setCountry(null);
		setCurrency(null);
	}

	function remove(code: string): void {
		const next = { ...value };
		delete next[code];
		onChange(next);
	}

	return (
		<div style={{ display: "grid", gap: 8 }}>
			{Object.entries(value).map(([code, cur]) => (
				<div key={code} style={row}>
					<span style={{ minWidth: 160 }}>
						{names.get(code) ?? code} ({code}) → {cur}
					</span>
					{enabledCurrencies.includes(cur) ? null : (
						<span style={{ color: T.warning }}>{cur} is not enabled, so this is ignored</span>
					)}
					<Button
						size="sm"
						variant="secondary"
						onClick={() => remove(code)}
						disabled={disabled}
						aria-label={`Remove ${names.get(code) ?? code}`}
					>
						Remove
					</Button>
				</div>
			))}
			<div style={row}>
				<div style={{ flex: "1 1 180px", minWidth: 0 }}>
					<Combobox
						value={country}
						onChange={setCountry}
						options={available}
						placeholder="Country"
						disabled={disabled}
					/>
				</div>
				<div style={{ flex: "1 1 140px", minWidth: 0 }}>
					<Combobox
						value={currency}
						onChange={setCurrency}
						options={currencyOptions(enabledCurrencies)}
						placeholder="Currency"
						disabled={disabled}
					/>
				</div>
				<Button
					size="sm"
					variant="secondary"
					onClick={add}
					disabled={disabled || !country || !currency}
				>
					Add country
				</Button>
			</div>
		</div>
	);
}

/** Cards holding the payment provider choice and keys: admin-only. */
function isPaymentGroup(group: Group): boolean {
	return group === "provider" || group === "stripe";
}

interface GroupBodyProps {
	group: Group;
	saved: SettingsShape;
	draft: Draft;
	errors: Record<string, string>;
	enabledCurrencies: string[];
	connectEnabled: boolean;
	/** False when another payment provider is active. */
	stripeActive: boolean;
	setField: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
	disabled: boolean;
}

/**
 * The chosen payment provider. With a choice of providers, null until the
 * merchant picks one (unless Stripe keys already exist); otherwise Stripe.
 */
function selectedProvider(saved: SettingsShape, draft: Draft, withPicker: boolean): string | null {
	const chosen = eff("paymentProvider", saved, draft) as string | null | undefined;
	if (chosen) return chosen;
	if (!withPicker) return "stripe";
	return saved._secrets?.stripeSecretKey?.isSet ? "stripe" : null;
}

function eff<K extends keyof Draft>(
	key: K,
	saved: SettingsShape,
	draft: Draft,
): Draft[K] | undefined {
	if (key in draft) return draft[key];
	return savedValue(saved, key) as Draft[K] | undefined;
}

export function GroupBody({
	group,
	saved,
	draft,
	errors,
	enabledCurrencies,
	connectEnabled,
	stripeActive,
	setField,
	disabled,
}: GroupBodyProps) {
	if (group === "store") {
		const defaultCurrency = (eff("defaultCurrency", saved, draft) as string | null) ?? null;
		const storeCountry = (eff("storeCountry", saved, draft) as string | null) ?? null;
		return (
			<>
				<FormField
					label="Shop country"
					description="Where the shop is based. Checkout starts on this country; customers can change it."
					error={errors.storeCountry}
				>
					<Combobox
						value={storeCountry}
						onChange={(next) => setField("storeCountry", next ?? null)}
						options={countryOptions()}
						placeholder="Select the shop's country"
						disabled={disabled}
						{...(errors.storeCountry ? { invalid: true } : {})}
					/>
				</FormField>
				<FormField
					label="Enabled currencies"
					description="Customers can only check out in these currencies. Add the codes your pricing supports."
					error={errors.enabledCurrencies}
				>
					<MultiSelect
						value={enabledCurrencies}
						onChange={(next) => setField("enabledCurrencies", next)}
						options={currencyOptions()}
						placeholder="Add a currency…"
						disabled={disabled}
						{...(errors.enabledCurrencies ? { invalid: true } : {})}
						minItems={1}
					/>
				</FormField>
				<FormField
					label="Default currency"
					description="Used when a shopper's preferred currency can't be determined. Must be one of the enabled currencies above."
					error={errors.defaultCurrency}
				>
					<Combobox
						value={defaultCurrency}
						onChange={(next) => setField("defaultCurrency", next ?? null)}
						options={currencyOptions(enabledCurrencies)}
						placeholder={
							enabledCurrencies.length === 0
								? "Enable at least one currency first"
								: "Select default currency"
						}
						disabled={disabled || enabledCurrencies.length === 0}
						{...(errors.defaultCurrency ? { invalid: true } : {})}
					/>
				</FormField>
				{enabledCurrencies.length > 1 ? (
					<FormField
						label="Starting currency by country"
						description="Visitors from these countries start in the currency you choose here; everyone else starts in the default currency. Their cart then keeps that currency, and they can still switch while it's empty."
						error={errors.currencyByCountry}
					>
						<StartingCurrencyList
							value={
								(eff("currencyByCountry", saved, draft) as Record<string, string> | null) ?? {}
							}
							enabledCurrencies={enabledCurrencies}
							onChange={(next) => setField("currencyByCountry", next)}
							disabled={disabled}
						/>
					</FormField>
				) : null}
			</>
		);
	}

	if (group === "provider") {
		const providers = saved._providers ?? [];
		const selectedId = selectedProvider(saved, draft, true);
		const selected = providers.find((p) => p.id === selectedId);
		return (
			<>
				<ProviderCards
					providers={providers.map((p) => ({
						id: p.id,
						label: p.label,
						description: p.description ?? null,
						logo: p.logo ?? null,
						brandColour: p.brandColour ?? null,
					}))}
					selectedId={selectedId}
					onSelect={(id) => setField("paymentProvider", id)}
					disabled={disabled}
				/>
				{errors.paymentProvider && (
					<p role="alert" style={{ color: T.danger, margin: "0 0 0.75rem" }}>
						{errors.paymentProvider}
					</p>
				)}
				{!selected && (
					<p style={{ color: T.textMuted, margin: "0 0 0.75rem", fontSize: "0.9em" }}>
						Pick a provider to set it up. Nothing is charged until you finish.
					</p>
				)}
				{selected && selected.id !== "stripe" && (
					<>
						{selected.checkoutStyles?.includes("on_page") ? (
							<FormField
								label="How customers pay"
								description={`Hosted sends customers to ${selected.label}'s page and back. On your page opens ${selected.label} over your checkout, so customers never leave your store.`}
								error={errors.checkoutMode}
							>
								<Select
									value={eff("checkoutMode", saved, draft) === "embedded" ? "embedded" : "hosted"}
									options={[
										{ value: "hosted", label: `Hosted by ${selected.label}` },
										{ value: "embedded", label: "On your page" },
									]}
									onChange={(e) => setField("checkoutMode", e.currentTarget.value as CheckoutMode)}
									disabled={disabled}
								/>
							</FormField>
						) : (
							<p style={{ color: T.textMuted, margin: "0 0 0.75rem", fontSize: "0.9em" }}>
								Customers pay on {selected.label}'s hosted page and come back to your store.
							</p>
						)}
						{!selected.checkoutStyles?.includes("on_page") &&
							eff("checkoutMode", saved, draft) === "embedded" && (
								<Alert type="warning" title="Checkout is set to embedded">
									{selected.label} doesn't offer on-page checkout, so checkout will refuse payments
									until it is set to hosted.{" "}
									<Button
										variant="secondary"
										onClick={() => setField("checkoutMode", "hosted")}
										disabled={disabled}
									>
										Switch to hosted
									</Button>
								</Alert>
							)}
						<SecretField
							keyName={`${selected.id}SecretKey`}
							label={selected.credentialFields?.secretKey?.label ?? `${selected.label} secret key`}
							description={credentialDescription(selected.credentialFields?.secretKey)}
							meta={selected.secrets?.secretKey}
							saved={saved}
							draft={draft}
							errors={errors}
							setField={setField}
							disabled={disabled}
						/>
						<SecretField
							keyName={`${selected.id}WebhookSecret`}
							label={
								selected.credentialFields?.webhookSecret?.label ??
								`${selected.label} webhook secret`
							}
							description={credentialDescription(selected.credentialFields?.webhookSecret)}
							meta={selected.secrets?.webhookSecret}
							saved={saved}
							draft={draft}
							errors={errors}
							setField={setField}
							disabled={disabled}
						/>
						{selected.credentialFields?.publicKey && (
							<SecretField
								keyName={`${selected.id}PublicKey`}
								label={selected.credentialFields.publicKey.label ?? `${selected.label} public key`}
								description={credentialDescription(selected.credentialFields.publicKey)}
								meta={selected.secrets?.publicKey}
								saved={saved}
								draft={draft}
								errors={errors}
								setField={setField}
								disabled={disabled}
							/>
						)}
						{selected.canCheckConnection && (
							<ProviderConnectionCheck providerId={selected.id} label={selected.label} />
						)}
					</>
				)}
			</>
		);
	}

	if (group === "stripe") {
		const pkValue = (eff("stripePublishableKey", saved, draft) as string | null) ?? "";
		const checkoutModeValue =
			(eff("checkoutMode", saved, draft) as CheckoutMode | null) ?? "hosted";
		return (
			<>
				{stripeActive && (
					<FormField
						label="Checkout flow"
						description="Hosted redirects the customer to a Stripe-hosted page (less PCI scope, mobile-friendly, minimal UI to maintain). Embedded keeps the payment form on your storefront using Stripe Elements."
						error={errors.checkoutMode}
					>
						<Select
							value={checkoutModeValue}
							options={[
								{ value: "hosted", label: "Hosted by Stripe (recommended)" },
								{ value: "embedded", label: "Embedded (Stripe Elements on-site)" },
							]}
							onChange={(e) => setField("checkoutMode", e.currentTarget.value as CheckoutMode)}
							disabled={disabled}
						/>
					</FormField>
				)}
				<SecretField
					keyName="stripeSecretKey"
					label="Stripe secret key"
					description="Test keys start with sk_test_, live keys with sk_live_. Never shared with the browser."
					saved={saved}
					draft={draft}
					errors={errors}
					setField={setField}
					disabled={disabled}
				/>
				<FormField
					label="Stripe publishable key"
					description="pk_test_ or pk_live_. Safe to expose in the storefront bundle."
					error={errors.stripePublishableKey}
				>
					<Input
						value={pkValue}
						onChange={(e) => setField("stripePublishableKey", e.currentTarget.value)}
						placeholder="pk_test_…"
						disabled={disabled}
						autoComplete="off"
					/>
				</FormField>
				<SecretField
					keyName="stripeWebhookSecret"
					label="Stripe webhook secret"
					description="whsec_… from `stripe listen` or the webhooks page."
					saved={saved}
					draft={draft}
					errors={errors}
					setField={setField}
					disabled={disabled}
				/>
				<StripePing typedKey={(draft.stripeSecretKey as string | undefined)?.trim() || undefined} />
			</>
		);
	}

	if (group === "reviews") {
		const requireApproval = !!eff("reviewsRequireApproval", saved, draft);
		const requirePurchase = !!eff("reviewsRequirePurchase", saved, draft);
		return (
			<>
				<FormField
					description="New reviews stay in the pending queue until you approve them."
					error={errors.reviewsRequireApproval}
				>
					<Toggle
						label="Require moderator approval"
						checked={requireApproval}
						onChange={(v) => setField("reviewsRequireApproval", v)}
						disabled={disabled}
					/>
				</FormField>
				<FormField
					description="Only customers with a completed order for the product can leave a review."
					error={errors.reviewsRequirePurchase}
				>
					<Toggle
						label="Verified purchase required"
						checked={requirePurchase}
						onChange={(v) => setField("reviewsRequirePurchase", v)}
						disabled={disabled}
					/>
				</FormField>
			</>
		);
	}

	if (group === "downloads") {
		return (
			<>
				<FormField
					label="Download token TTL (hours)"
					description="How long a signed download URL stays valid after first access."
					error={errors.downloadTokenTtlHours}
				>
					<NumberInput
						value={eff("downloadTokenTtlHours", saved, draft) as number | null | undefined}
						onChange={(v) => setField("downloadTokenTtlHours", v ?? null)}
						min={1}
						max={8760}
						suffix="hours"
						disabled={disabled}
						{...(errors.downloadTokenTtlHours ? { invalid: true } : {})}
					/>
				</FormField>
				<FormField
					label="Download max uses"
					description="Maximum number of times a single download link can be redeemed."
					error={errors.downloadMaxUses}
				>
					<NumberInput
						value={eff("downloadMaxUses", saved, draft) as number | null | undefined}
						onChange={(v) => setField("downloadMaxUses", v ?? null)}
						min={1}
						max={10000}
						disabled={disabled}
						{...(errors.downloadMaxUses ? { invalid: true } : {})}
					/>
				</FormField>
				<FormField
					label="Download grant expiry (days)"
					description="How long a customer keeps access after purchase before the grant expires."
					error={errors.downloadGrantExpiryDays}
				>
					<NumberInput
						value={eff("downloadGrantExpiryDays", saved, draft) as number | null | undefined}
						onChange={(v) => setField("downloadGrantExpiryDays", v ?? null)}
						min={1}
						max={3650}
						suffix="days"
						disabled={disabled}
						{...(errors.downloadGrantExpiryDays ? { invalid: true } : {})}
					/>
				</FormField>
			</>
		);
	}

	if (group === "accounts") {
		const enabled = !!eff("customerAccountsEnabled", saved, draft);
		return (
			<>
				<FormField
					description="Let buyers sign in with an emailed link to see their orders, downloads and addresses."
					error={errors.customerAccountsEnabled}
				>
					<Toggle
						label="Customer accounts"
						checked={enabled}
						onChange={(v) => setField("customerAccountsEnabled", v)}
						disabled={disabled}
					/>
				</FormField>
				{enabled && saved._emailConfigured === false && (
					<Alert type="warning">
						Sign-in links need an email provider. Set one up under EmDash → Settings → Email.
					</Alert>
				)}
			</>
		);
	}

	if (group === "marketing") {
		return (
			<>
				<FormField
					label="Abandoned-cart email delay (hours)"
					description="Wait this long after a cart is idle before sending the first recovery email."
					error={errors.abandonedCartDelayHours}
				>
					<NumberInput
						value={eff("abandonedCartDelayHours", saved, draft) as number | null | undefined}
						onChange={(v) => setField("abandonedCartDelayHours", v ?? null)}
						min={1}
						max={720}
						suffix="hours"
						disabled={disabled}
						{...(errors.abandonedCartDelayHours ? { invalid: true } : {})}
					/>
				</FormField>
				<FormField
					label="Abandoned-cart restore token TTL (days)"
					description="How long the one-click restore link in the recovery email remains valid."
					error={errors.abandonedCartTokenTtlDays}
				>
					<NumberInput
						value={eff("abandonedCartTokenTtlDays", saved, draft) as number | null | undefined}
						onChange={(v) => setField("abandonedCartTokenTtlDays", v ?? null)}
						min={1}
						max={365}
						suffix="days"
						disabled={disabled}
						{...(errors.abandonedCartTokenTtlDays ? { invalid: true } : {})}
					/>
				</FormField>
			</>
		);
	}

	if (group === "vendors") {
		return (
			<FormField
				label="Applications"
				description="Approve: you approve each application on the Vendors page. Anyone: the settings link is emailed as soon as they apply."
				error={errors.vendorApplications}
			>
				<Select
					value={(eff("vendorApplications", saved, draft) as string | null) ?? "approve"}
					options={Object.entries(APPLICATION_MODE_LABELS).map(([value, label]) => ({
						value,
						label,
					}))}
					onChange={(e) =>
						setField("vendorApplications", e.currentTarget.value as VendorApplicationMode)
					}
					disabled={disabled}
				/>
			</FormField>
		);
	}

	if (group === "extensions") {
		const generated = typeof draft.extensionSecret === "string" ? draft.extensionSecret : "";
		return (
			<>
				{generated ? (
					<FormField
						label="Extension shared secret"
						description="Copy this now, then save. It is masked after save. Sibling plugins send it as X-DashCommerce-Extension-Secret."
						error={errors.extensionSecret}
					>
						<Input
							value={generated}
							onChange={(e) => {
								const raw = e.currentTarget.value;
								setField("extensionSecret", raw === "" ? undefined : raw);
							}}
							autoComplete="off"
							disabled={disabled}
						/>
					</FormField>
				) : (
					<SecretField
						keyName="extensionSecret"
						label="Extension shared secret"
						description="At least 16 characters. Sibling plugins send this as X-DashCommerce-Extension-Secret (or Authorization: Bearer). Generate one, copy it, then save."
						saved={saved}
						draft={draft}
						errors={errors}
						setField={setField}
						disabled={disabled}
					/>
				)}
				<Button
					variant="secondary"
					disabled={disabled}
					onClick={() => {
						const bytes = new Uint8Array(32);
						crypto.getRandomValues(bytes);
						let hex = "";
						for (const b of bytes) hex += b.toString(16).padStart(2, "0");
						setField("extensionSecret", hex);
					}}
				>
					Generate a secret
				</Button>
				<p style={{ margin: "0.75rem 0 0" }}>
					<MarketplaceLink href={MARKETPLACE_EXTENSIONS}>Browse extensions ↗</MarketplaceLink>
				</p>
			</>
		);
	}

	if (group === "counter") {
		const counterOn = eff("counterSalesEnabled", saved, draft) === true;
		return (
			<>
				<FormField
					description="Adds Counter sale for editors and admins. Refunds stay admin-only."
					error={errors.counterSalesEnabled}
				>
					<Toggle
						label="Turn on counter sales"
						checked={counterOn}
						onChange={(v) => setField("counterSalesEnabled", v)}
						disabled={disabled}
					/>
				</FormField>
				{counterOn && saved.counterSalesEnabled === true && (
					<p style={{ margin: "0 0 0.75rem" }}>
						<a href="./counter">Open Counter sale</a>
					</p>
				)}
				<FormField
					label="Close the counter after (minutes without use)"
					description="The Counter sale page clears the sale and closes after this long without use, so an unattended device can't sell under someone else's name. Default 15."
					error={errors.counterIdleMinutes}
				>
					<NumberInput
						value={eff("counterIdleMinutes", saved, draft) as number | null | undefined}
						onChange={(v) => setField("counterIdleMinutes", v ?? null)}
						min={1}
						max={240}
						suffix="minutes"
						disabled={disabled}
						{...(errors.counterIdleMinutes ? { invalid: true } : {})}
					/>
				</FormField>
				<FormField
					label="Shop email for walk-in sales"
					description="The payment provider needs an email for every payment. When the customer gives none at the counter, this address is used (no receipt is sent to it). Leave empty to use the seller's own email."
					error={errors.storeEmail}
				>
					<Input
						type="email"
						value={(eff("storeEmail", saved, draft) as string | null | undefined) ?? ""}
						onChange={(e) => setField("storeEmail", e.currentTarget.value.trim() || null)}
						placeholder="shop@example.com"
						disabled={disabled}
						autoComplete="off"
					/>
				</FormField>
			</>
		);
	}

	if (group === "connect") {
		return (
			<>
				<FormField
					description="When on, products can be assigned to vendors and payouts split on each sale."
					error={errors.connectEnabled}
				>
					<Toggle
						label="Enable multi-vendor marketplace"
						checked={connectEnabled}
						onChange={(v) => setField("connectEnabled", v)}
						disabled={disabled}
					/>
				</FormField>
				<FormField
					label="Platform fee %"
					description={
						connectEnabled
							? "Percentage of each vendor sale routed to the platform account."
							: "Enable multi-vendor marketplace above to edit the fee."
					}
					error={errors.connectPlatformFeePercent}
				>
					<NumberInput
						value={eff("connectPlatformFeePercent", saved, draft) as number | null | undefined}
						onChange={(v) => setField("connectPlatformFeePercent", v ?? null)}
						min={0}
						max={100}
						step={0.1}
						suffix="%"
						disabled={disabled || !connectEnabled}
						{...(errors.connectPlatformFeePercent ? { invalid: true } : {})}
					/>
				</FormField>
				{connectEnabled && (
					<SecretField
						keyName="stripeConnectWebhookSecret"
						label="Connected accounts webhook secret"
						description="whsec_… from a Stripe “Connected accounts” destination sending account.updated and payout.* to the same webhook URL."
						saved={saved}
						draft={draft}
						errors={errors}
						setField={setField}
						disabled={disabled}
					/>
				)}
			</>
		);
	}

	return null;
}

/** "Starts with sk_test_ or rk_test_. From the dashboard." from a provider's field spec. */
function credentialDescription(field: CredentialField | undefined): string | undefined {
	const parts: string[] = [];
	if (field?.prefixes?.length) parts.push(`Starts with ${field.prefixes.join(" or ")}.`);
	if (field?.help) parts.push(field.help);
	return parts.length > 0 ? parts.join(" ") : undefined;
}

function SecretField({
	keyName,
	label,
	description,
	meta: metaOverride,
	saved,
	draft,
	errors,
	setField,
	disabled,
}: {
	/** `stripeSecretKey`, `stripeWebhookSecret`, or a provider's `<id>SecretKey` / `<id>WebhookSecret` / `<id>PublicKey`. */
	keyName: string;
	label: string;
	description?: string;
	/** Set/hint status; defaults to the fixed `_secrets` entry for `keyName`. */
	meta?: SecretMeta;
	saved: SettingsShape;
	draft: Draft;
	errors: Record<string, string>;
	setField: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
	disabled: boolean;
}) {
	const meta = metaOverride ?? saved._secrets?.[keyName];
	const value = (draft[keyName] as string | undefined) ?? "";
	return (
		<FormField
			label={label}
			description={
				meta?.isSet ? `Leave blank to keep current (${meta.hint ?? "set"}).` : description
			}
			error={errors[keyName]}
		>
			<Input
				type="password"
				value={value}
				onChange={(e) => {
					const raw = e.currentTarget.value;
					setField(keyName, raw === "" ? undefined : raw);
				}}
				placeholder={meta?.isSet ? (meta.hint ?? "••••") : description}
				autoComplete="new-password"
				disabled={disabled}
			/>
		</FormField>
	);
}

/** Checks the secret key typed above when there is one, otherwise the saved key. */
function StripePing({ typedKey }: { typedKey?: string }) {
	const api = usePluginAPI();
	const [pending, setPending] = useState(false);
	const [result, setResult] = useState<
		| { ok: true; accountId?: string; chargesEnabled: boolean; payoutsEnabled: boolean }
		| { ok: false; error: string }
		| null
	>(null);

	async function run(): Promise<void> {
		setPending(true);
		setResult(null);
		try {
			const res = await api.post<
				| { ok: true; accountId: string; chargesEnabled: boolean; payoutsEnabled: boolean }
				| { ok: false; error: string }
			>("admin/stripe/ping", typedKey ? { secretKey: typedKey } : {});
			setResult(res);
			if (res.ok) toast.success("Stripe connection verified");
			else toast.error("Stripe check failed", res.error);
		} catch (err) {
			const message = err instanceof Error ? err.message : "Request failed";
			setResult({ ok: false, error: message });
			toast.error("Stripe check failed", message);
		} finally {
			setPending(false);
		}
	}

	return (
		<div style={{ marginTop: 12 }}>
			<Button variant="secondary" onClick={run} disabled={pending}>
				{pending ? "Testing…" : "Test Stripe connection"}
			</Button>
			{result && result.ok && (
				<Alert type="success" title="Connected">
					Account <code>{result.accountId}</code> · charges{" "}
					{result.chargesEnabled ? "enabled" : "disabled"} · payouts{" "}
					{result.payoutsEnabled ? "enabled" : "disabled"}.
				</Alert>
			)}
			{result && !result.ok && (
				<Alert type="error" title="Stripe rejected the credentials">
					{result.error}
				</Alert>
			)}
		</div>
	);
}

/** "Test connection" for a registered provider that declares checkConnection. */
function ProviderConnectionCheck({ providerId, label }: { providerId: string; label: string }) {
	const api = usePluginAPI();
	const [pending, setPending] = useState(false);
	const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

	async function run(): Promise<void> {
		setPending(true);
		setResult(null);
		try {
			const res = await api.post<{ ok: boolean; message: string }>(
				"admin/payments/check-connection",
				{ providerId },
			);
			setResult(res);
			if (res.ok) toast.success(`${label} connection verified`);
			else toast.error(`${label} check failed`, res.message);
		} catch (err) {
			const message = err instanceof Error ? err.message : "Request failed";
			setResult({ ok: false, message });
			toast.error(`${label} check failed`, message);
		} finally {
			setPending(false);
		}
	}

	return (
		<div style={{ marginTop: 12 }}>
			<Button variant="secondary" onClick={run} disabled={pending}>
				{pending ? "Testing…" : `Test ${label} connection`}
			</Button>
			<p style={{ color: T.textMuted, margin: "0.5rem 0 0", fontSize: "0.85em" }}>
				Uses the saved keys, so save changes first.
			</p>
			{result && (
				<Alert
					type={result.ok ? "success" : "error"}
					title={result.ok ? "Connected" : `${label} rejected the credentials`}
				>
					{result.message}
				</Alert>
			)}
		</div>
	);
}

const srOnly: React.CSSProperties = {
	position: "absolute",
	width: 1,
	height: 1,
	overflow: "hidden",
	clip: "rect(0 0 0 0)",
	whiteSpace: "nowrap",
};

/** The admin tab bar, with a count on tabs holding errors or unsaved changes. */
export function SettingsTabBar({
	tabs,
	active,
	marks,
	onSelect,
}: {
	tabs: Array<{ id: SettingsTab; label: string }>;
	active: SettingsTab;
	marks: Record<SettingsTab, TabMark>;
	onSelect: (tab: SettingsTab) => void;
}) {
	return (
		<TabBar
			idPrefix="dc-settings"
			label="Settings"
			active={active}
			onSelect={onSelect}
			tabs={tabs.map((t) => {
				const { errors, unsaved } = marks[t.id];
				return {
					id: t.id,
					label: (
						<>
							{t.label}
							{(errors > 0 || unsaved > 0) && (
								<span
									data-mark={errors > 0 ? "error" : "unsaved"}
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
										background: errors > 0 ? T.dangerBg : T.warning,
									}}
								>
									{errors > 0 ? errors : unsaved}
								</span>
							)}
							{errors > 0 && (
								<span style={srOnly}>{` (${errors} error${errors === 1 ? "" : "s"})`}</span>
							)}
							{errors === 0 && unsaved > 0 && (
								<span style={srOnly}>
									{` (${unsaved} unsaved change${unsaved === 1 ? "" : "s"})`}
								</span>
							)}
						</>
					),
				};
			})}
		/>
	);
}

function StickyBar({
	isDirty,
	dirtyCount,
	saving,
	onSave,
	onDiscard,
}: {
	isDirty: boolean;
	dirtyCount: number;
	saving: boolean;
	onSave: () => void;
	onDiscard: () => void;
}) {
	return (
		<div
			style={{
				position: "sticky",
				bottom: 0,
				left: 0,
				right: 0,
				background: T.surface,
				borderTop: `1px solid ${T.hairline}`,
				padding: "0.75rem 1rem",
				display: "flex",
				alignItems: "center",
				justifyContent: "space-between",
				gap: 12,
				boxShadow: T.shadowSm,
				zIndex: 10,
				marginTop: "auto",
			}}
		>
			<span style={{ color: isDirty ? T.warning : T.textSubtle, fontSize: "0.9em" }}>
				{saving
					? "Saving…"
					: isDirty
						? `${dirtyCount} unsaved change${dirtyCount === 1 ? "" : "s"}`
						: "All changes saved"}
			</span>
			<div style={{ display: "flex", gap: 8 }}>
				<Button variant="secondary" onClick={onDiscard} disabled={!isDirty || saving}>
					Discard
				</Button>
				<Button variant="primary" onClick={onSave} disabled={!isDirty || saving}>
					{saving ? "Saving…" : "Save all"}
				</Button>
			</div>
		</div>
	);
}
