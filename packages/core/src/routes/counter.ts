/**
 * Counter sales (in-person checkout) — admin routes.
 *
 *   GET  /admin/counter/setup?currency=        provider, currencies, methods, terminals
 *   GET  /admin/counter/products?q=&currency=  products staff can sell
 *   POST /admin/counter/sale                   price the lines, hold stock, store the
 *                                              draft and ask the provider for payment
 *   GET  /admin/counter/status?draft=          pending | paid (order number) | failed
 *
 * Staff add products at the counter; the customer pays by a prompt on their
 * phone (M-PESA and other mobile money), on a card terminal, or on the
 * provider's own payment page opened on their phone ("Pay on their phone":
 * a QR code or a shared link), whichever the shop's provider offers. The order is created through the same path as an
 * online order (stock, coupons, receipt email), from the signed webhook or
 * from the status check, whichever confirms first, marked
 * `channel: "in_person"` with the staff member in `soldBy` (and their name
 * or email in `soldByName`).
 *
 * Counter sales are off until an admin turns them on in Settings; until then
 * every route here answers 404. Editors and Admins may sell. Refunds stay
 * admin-only.
 */

import type { PluginContext, RouteContext } from "emdash";
import { recalculate } from "../cart/calculate";
import { createLock, newLock, releaseLock } from "../cart/lock";
import { newCart } from "../cart/store";
import { normalizeCurrencyList } from "../data/currencies";
import { sendCounterPaymentLink } from "../emails/counter-link";
import { COUNTER_STAND_IN_NAME } from "../emails/format";
import { isTrackedProduct, readLiveOnHand, recordStamp } from "../inventory/stock";
import { WALK_IN_CUSTOMER_EMAIL, findOrderByPaymentIntent } from "../orders/create";
import {
	DEFAULT_PAYMENT_PROVIDER_ID,
	getPaymentProvider,
	isCurrencyNotSupportedError,
	loadPaymentProviderCredentials,
	verifyHostedCheckoutPayment,
	type InPersonMethodType,
	type PaymentProvider,
	type PaymentProviderCredentials,
	type PaymentProviderSplitAllocation,
	type StartInPersonPaymentInput,
	type StartInPersonPaymentResult,
} from "../payment-provider";
import { normalizeProductFields } from "../products/normalize";
import { resolvePrice } from "../products/pricing";
import { readPricingPolicy } from "../cart/pricing-policy";
import { DEFAULT_COUNTER_IDLE_MINUTES } from "../settings/schema";
import type { Address, CartLineItem, CartState } from "../types";
import { randomId } from "../util/ids";
import { getPublicSiteUrl } from "../util/site-url";
import { computeProviderSplit } from "../vendors/provider-split";
import { type CheckoutDraftSnapshot, draftKey, repriceAndCheckStock } from "./checkout";
import { EDITOR_ROUTE_PERMISSION } from "./route-permissions";
import { settleVerifiedHostedPayment } from "./webhook";

/** EmDash's `Role.EDITOR`. Plugin routes see the caller's role as a number. */
const EMDASH_EDITOR_ROLE = 40;

const HOLD_TTL_MS = 15 * 60 * 1000;
/**
 * How long the page waits for the customer before calling it timed out and
 * releasing the stock. A phone prompt expires on the phone well before this;
 * a terminal needs the customer to walk up to it.
 */
const COUNTER_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_LINES = 50;
const MAX_QUANTITY = 999;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const TERMINAL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DRAFT_ID_RE = /^[0-9a-f]{32}$/;

type CounterMethod = StartInPersonPaymentInput["method"];

/** Offered in this order; the first one available is the page's default. */
const METHOD_ORDER: readonly InPersonMethodType[] = ["phone", "link", "terminal"];

const METHOD_LABELS: Record<InPersonMethodType, string> = {
	phone: "phone prompt",
	terminal: "card terminal",
	link: "Pay on their phone",
};

/** What the status route reports, kept in KV under `counter:<draftId>`. */
export interface CounterSaleRecord {
	orderDraftId: string;
	providerId: string;
	method: CounterMethod["type"];
	paymentReference: string;
	/** `link` only: the provider's payment page, shown while the sale waits. */
	paymentUrl?: string;
	/** `link` only: whether the link was emailed to the customer. */
	linkEmailed?: boolean;
	amount: number;
	currency: string;
	soldBy: string;
	startedAt: string;
	status: "pending" | "paid" | "failed";
	/** `declined` (refused or cancelled at the provider) or `timed_out`. */
	failure?: "declined" | "timed_out";
	reason?: string;
	orderId?: string;
	orderNumber?: string;
	/**
	 * The first attempt of this sale. A Retry carries it on, so attempts
	 * that replaced one another share it; absent on records from before it
	 * was kept.
	 */
	retryChain?: string;
}

function counterKey(orderDraftId: string): string {
	return `counter:${orderDraftId}`;
}

/** The draft holding a staff member's stock, so a retry replaces it. */
function holdKey(staffId: string): string {
	return `counter-hold:${staffId}`;
}

/** Whether a provider's error is about the payer's email address. */
export function refusesEmail(message: string): boolean {
	return /e-?mail/i.test(message);
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

/** Errors in EmDash's shape, so the admin shows the message itself. */
function fail(message: string, status: number, extra: Record<string, unknown> = {}): Response {
	return json({ error: { code: "COUNTER_SALE", message }, ...extra }, status);
}

function getCtx(routeCtx: RouteContext, ctx?: PluginContext): PluginContext {
	return (ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
}

type Seller = { id: string; email?: string; name?: string };

/** The signed-in Editor or Admin, or null for anyone else (or no user). */
function seller(routeCtx: RouteContext): Seller | null {
	const user = routeCtx.user;
	if (!user || typeof user.role !== "number" || user.role < EMDASH_EDITOR_ROLE) return null;
	if (typeof user.id !== "string" || user.id === "") return null;
	return {
		id: user.id,
		...(typeof user.email === "string" ? { email: user.email } : {}),
		...(typeof user.name === "string" && user.name.trim() !== "" ? { name: user.name.trim() } : {}),
	};
}

/** How the order names the seller: their name, else their email. */
function sellerLabel(staff: Seller): string | undefined {
	return staff.name ?? (staff.email || undefined);
}

/** Counter sales stay off until an admin turns them on in Settings. */
async function counterSalesOn(ctx: PluginContext): Promise<boolean> {
	return (await ctx.kv.get<boolean>("settings:counterSalesEnabled")) === true;
}

/** While counter sales are off, the counter routes don't exist. */
function notFound(): Response {
	return json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
}

function notAllowed(): Response {
	return json(
		{
			error: {
				code: "COUNTER_NOT_ALLOWED",
				message: "Only an editor or admin can sell at the counter.",
			},
		},
		403,
	);
}

interface CounterProvider {
	provider: PaymentProvider;
	credentials: PaymentProviderCredentials;
}

/** The shop's payment provider, if it can take in-person payments. */
async function counterProvider(ctx: PluginContext): Promise<CounterProvider | string> {
	const id = (await ctx.kv.get<string>("settings:paymentProvider")) ?? DEFAULT_PAYMENT_PROVIDER_ID;
	const provider = getPaymentProvider(id);
	if (!provider) return `Payment provider "${id}" is not available.`;
	if (
		!provider.startInPersonPayment ||
		!provider.getPaymentStatus ||
		(provider.inPersonMethods ?? []).length === 0
	) {
		return `${provider.label} can't take in-person payments.`;
	}
	const credentials = await loadPaymentProviderCredentials(ctx.kv, provider.id);
	if (!credentials) return `Add your ${provider.label} keys in Settings first.`;
	return { provider, credentials };
}

/** The provider's in-person methods that can take payment in this currency. */
function methodsFor(provider: PaymentProvider, currency: string): InPersonMethodType[] {
	const declared = provider.inPersonMethods ?? [];
	return METHOD_ORDER.filter((method) => {
		if (!declared.includes(method)) return false;
		const only = provider.inPersonCurrencies?.[method];
		return !only || only.includes(currency);
	});
}

async function defaultCurrency(ctx: PluginContext): Promise<string> {
	return ((await ctx.kv.get<string>("settings:defaultCurrency")) ?? "USD").toUpperCase();
}

async function shopCurrency(ctx: PluginContext, requested: unknown): Promise<string> {
	if (typeof requested === "string" && /^[A-Za-z]{3}$/.test(requested.trim())) {
		return requested.trim().toUpperCase();
	}
	return defaultCurrency(ctx);
}

/** The currencies turned on in Settings, the default first. */
async function enabledCurrencies(ctx: PluginContext): Promise<string[]> {
	const fallback = await defaultCurrency(ctx);
	const enabled = normalizeCurrencyList(
		(await ctx.kv.get<unknown>("settings:enabledCurrencies")) ?? [],
	);
	return [fallback, ...enabled.filter((c) => c !== fallback)];
}

/**
 * Whether the counter may sell in this currency. With no list turned on in
 * Settings, any currency the provider takes; with one, the currencies on it
 * and the default.
 */
async function currencyTurnedOn(ctx: PluginContext, currency: string): Promise<boolean> {
	const enabled = normalizeCurrencyList(
		(await ctx.kv.get<unknown>("settings:enabledCurrencies")) ?? [],
	);
	if (enabled.length === 0) return true;
	return (await enabledCurrencies(ctx)).includes(currency);
}

/**
 * Products the counter can't sell: subscriptions, and vendors' products
 * unless a method can split the payment.
 */
function notSoldAtCounter(
	fields: ReturnType<typeof normalizeProductFields>,
	vendorsSellable: boolean,
): boolean {
	return Boolean(fields.subscriptionConfig) || (Boolean(fields.vendorId) && !vendorsSellable);
}

/**
 * The currencies the counter can sell in: turned on in Settings, taken by
 * the provider, and with at least one product priced in them (of the first
 * 200, as the product list scans).
 */
async function counterCurrencies(ctx: PluginContext, provider: PaymentProvider): Promise<string[]> {
	const candidates = (await enabledCurrencies(ctx)).filter((c) => provider.supportsCurrency(c));
	if (candidates.length <= 1 || !ctx.content?.list) return candidates;
	const priced = new Set<string>();
	const result = await ctx.content.list("products", { limit: 200 });
	for (const row of result.items) {
		const status = (row as { status?: string }).status;
		if (status !== undefined && status !== "published") continue;
		const fields = normalizeProductFields(row.data as Record<string, unknown>);
		if (fields.subscriptionConfig) continue;
		for (const currency of candidates) {
			if (!priced.has(currency) && resolvePrice({ product: fields, variant: null, currency })) {
				priced.add(currency);
			}
		}
		if (priced.size === candidates.length) break;
	}
	return candidates.filter((c) => priced.has(c));
}

// ────────────────────────────────────────────────────────────────────────────
// Input validation
// ────────────────────────────────────────────────────────────────────────────

interface SaleLine {
	productId: string;
	variantId?: string;
	quantity: number;
}

interface SaleInput {
	lines: SaleLine[];
	method: CounterMethod;
	customerEmail?: string;
	/** For the order; a phone sale's prompt number is used when not given. */
	customerPhone?: string;
	currency: unknown;
	/** The draft of the attempt this one retries. */
	retryOf?: string;
}

/**
 * A phone number the provider can place: international (`+254712345678` or
 * `254712345678`) or national with its leading 0 (`0712345678`). A bare
 * `712345678` is refused: without the 0 or the country code we can't tell
 * which country it is in.
 */
export function normalisePhone(raw: string): string | null {
	const phone = raw.replace(/[\s().-]/g, "");
	return /^(\+\d{8,15}|0\d{8,14}|[1-9]\d{10,14})$/.test(phone) ? phone : null;
}

const PHONE_HELP =
	"Enter the customer's phone number with its leading 0 or country code, for example 0712345678 or +254712345678.";

function parseSaleInput(raw: unknown): SaleInput | string {
	if (!raw || typeof raw !== "object") return "Send the sale as JSON.";
	const body = raw as Record<string, unknown>;

	if (!Array.isArray(body.lines) || body.lines.length === 0) return "Add at least one product.";
	if (body.lines.length > MAX_LINES) return `A counter sale takes up to ${MAX_LINES} lines.`;
	const merged = new Map<string, SaleLine>();
	for (const entry of body.lines) {
		if (!entry || typeof entry !== "object") return "Each line needs a product and a quantity.";
		const line = entry as Record<string, unknown>;
		const { productId, variantId, quantity } = line;
		if (typeof productId !== "string" || !ID_RE.test(productId)) {
			return "A line has no valid product.";
		}
		if (
			variantId !== undefined &&
			variantId !== null &&
			(typeof variantId !== "string" || !ID_RE.test(variantId))
		) {
			return "A line has an invalid variant.";
		}
		if (
			typeof quantity !== "number" ||
			!Number.isInteger(quantity) ||
			quantity < 1 ||
			quantity > MAX_QUANTITY
		) {
			return `Quantities must be whole numbers from 1 to ${MAX_QUANTITY}.`;
		}
		const key = `${productId}:${typeof variantId === "string" ? variantId : ""}`;
		const total = (merged.get(key)?.quantity ?? 0) + quantity;
		if (total > MAX_QUANTITY) return `Quantities must be whole numbers from 1 to ${MAX_QUANTITY}.`;
		merged.set(key, {
			productId,
			...(typeof variantId === "string" ? { variantId } : {}),
			quantity: total,
		});
	}

	const method = body.method as Record<string, unknown> | undefined;
	let parsedMethod: CounterMethod;
	if (method?.type === "phone") {
		const phone = typeof method.phone === "string" ? normalisePhone(method.phone) : null;
		if (!phone) return PHONE_HELP;
		parsedMethod = { type: "phone", phone };
	} else if (method?.type === "terminal") {
		const terminalId = method.terminalId;
		if (typeof terminalId !== "string" || !TERMINAL_ID_RE.test(terminalId)) {
			return "Choose a terminal.";
		}
		parsedMethod = { type: "terminal", terminalId };
	} else if (method?.type === "link") {
		parsedMethod = { type: "link" };
	} else {
		return "Choose how the customer pays: phone prompt, card terminal or Pay on their phone.";
	}

	let customerEmail: string | undefined;
	if (body.customerEmail !== undefined && body.customerEmail !== null && body.customerEmail !== "") {
		if (typeof body.customerEmail !== "string") return "The customer's email is not valid.";
		const email = body.customerEmail.trim().toLowerCase();
		if (email.length > 254 || !EMAIL_RE.test(email)) return "The customer's email is not valid.";
		customerEmail = email;
	}

	let customerPhone: string | undefined;
	if (body.customerPhone !== undefined && body.customerPhone !== null && body.customerPhone !== "") {
		const phone = typeof body.customerPhone === "string" ? normalisePhone(body.customerPhone) : null;
		if (!phone) return PHONE_HELP;
		customerPhone = phone;
	}

	let retryOf: string | undefined;
	if (body.retryOf !== undefined && body.retryOf !== null) {
		if (typeof body.retryOf !== "string" || !DRAFT_ID_RE.test(body.retryOf)) {
			return "Invalid retry.";
		}
		retryOf = body.retryOf;
	}

	return {
		lines: [...merged.values()],
		method: parsedMethod,
		...(retryOf ? { retryOf } : {}),
		...(customerEmail ? { customerEmail } : {}),
		...(customerPhone ? { customerPhone } : {}),
		currency: body.currency,
	};
}

// ────────────────────────────────────────────────────────────────────────────
// Sale
// ────────────────────────────────────────────────────────────────────────────

/** Order rows need an address; a counter sale has none, only the shop's country. */
function counterAddress(country: string, phone?: string): Address {
	return {
		...COUNTER_STAND_IN_NAME,
		line1: "",
		city: "",
		region: "",
		postalCode: "",
		country,
		...(phone ? { phone } : {}),
	};
}

async function startSale(
	ctx: PluginContext,
	routeCtx: RouteContext,
	staff: Seller,
): Promise<Response> {
	if (routeCtx.request.method !== "POST") return fail("Method not allowed", 405);
	const input = parseSaleInput(routeCtx.input);
	if (typeof input === "string") return fail(input, 400);

	const resolved = await counterProvider(ctx);
	if (typeof resolved === "string") return fail(resolved, 409);
	const { provider, credentials } = resolved;
	if (!(provider.inPersonMethods ?? []).includes(input.method.type)) {
		return fail(`${provider.label} can't take payments by ${METHOD_LABELS[input.method.type]}.`, 409);
	}
	if (input.method.type === "terminal") {
		const terminalId = input.method.terminalId;
		const terminals = provider.listTerminals ? await provider.listTerminals(ctx, credentials) : [];
		if (!terminals.some((t) => t.id === terminalId)) {
			return fail("That terminal isn't on your account.", 400);
		}
	}

	// Retry: the earlier attempt may have been paid after it timed out (a
	// late tap on the terminal). Check it first so the customer isn't
	// charged twice.
	let retryChain: string | undefined;
	if (input.retryOf) {
		const earlier = await ctx.kv.get<CounterSaleRecord>(counterKey(input.retryOf));
		retryChain = earlier?.retryChain ?? input.retryOf;
		if (earlier) {
			const now = await checkStatus(ctx, earlier);
			if (now.status === "paid") {
				return fail(`The earlier attempt was paid: order ${now.orderNumber ?? ""}.`, 409, {
					sale: publicRecord(now),
				});
			}
			if (now.status === "pending") {
				return fail("The earlier attempt is still waiting for the customer.", 409, {
					sale: publicRecord(now),
				});
			}
		}
	}

	const currency = await shopCurrency(ctx, input.currency);
	if (!(await currencyTurnedOn(ctx, currency))) {
		return fail(`${currency} isn't turned on in Settings.`, 400);
	}
	if (!provider.supportsCurrency(currency)) {
		return fail(`${provider.label} can't take payments in ${currency}.`, 400);
	}
	if (!methodsFor(provider, currency).includes(input.method.type)) {
		return fail(
			`${provider.label} can't take ${currency} payments by ${METHOD_LABELS[input.method.type]}.`,
			400,
		);
	}

	// Products: published and not a subscription. A vendor's product needs a
	// method that can split the payment.
	if (!ctx.content) return fail("Products are unavailable.", 500);
	const splitMethods = provider.inPersonSplitMethods ?? [];
	const items: CartLineItem[] = [];
	for (const line of input.lines) {
		const record = await ctx.content.get("products", line.productId);
		if (!record || record.status !== "published") {
			return fail("A product in this sale is not available.", 409);
		}
		const fields = normalizeProductFields(record.data as Record<string, unknown>);
		if (fields.subscriptionConfig) {
			return fail(`${fields.title} is a subscription; sell it online.`, 409);
		}
		if (fields.vendorId && !splitMethods.includes(input.method.type)) {
			const usable = splitMethods.filter((m) => methodsFor(provider, currency).includes(m));
			return usable.length === 0
				? fail(`${fields.title} belongs to a vendor; sell it online.`, 409)
				: fail(
						`${fields.title} belongs to a vendor; take payment by ${usable.map((m) => METHOD_LABELS[m]).join(" or ")}.`,
						409,
					);
		}
		items.push({
			lineId: randomId(),
			productId: line.productId,
			...(line.variantId ? { variantId: line.variantId } : {}),
			...(fields.vendorId ? { vendorId: fields.vendorId } : {}),
			quantity: line.quantity,
			unitPrice: { amount: 0, currency },
			lineSubtotal: { amount: 0, currency },
			title: fields.title,
			isDigital: fields.isVirtual || fields.isDownloadable,
		});
	}

	const sessionId = `counter:${staff.id}`;
	const country = ((await ctx.kv.get<string>("settings:storeCountry")) ?? "KE").toUpperCase();
	const phone =
		input.customerPhone ?? (input.method.type === "phone" ? input.method.phone : undefined);
	// The provider needs an email to take a payment; without the customer's,
	// the shop's own email (Settings) stands in, else the seller's. The order
	// itself goes to the shared walk-in customer, so the sale isn't counted
	// on anyone's record and no receipt is sent.
	const storeEmail = await ctx.kv.get<string>("settings:storeEmail");
	const shopEmail = typeof storeEmail === "string" && EMAIL_RE.test(storeEmail) ? storeEmail : undefined;
	const payerEmail = input.customerEmail ?? shopEmail ?? staff.email;
	if (!payerEmail || !EMAIL_RE.test(payerEmail)) {
		return fail("Enter the customer's email, or add a shop email for walk-in sales in Settings.", 400);
	}
	const address = counterAddress(country, phone);
	const base: CartState = {
		...newCart(sessionId, currency, staff.id),
		items,
		customerEmail: input.customerEmail ?? WALK_IN_CUSTOMER_EMAIL,
		billingAddress: address,
		shippingAddress: address,
	};

	const { items: priced, errors, stockEntries } = await repriceAndCheckStock(ctx, base);
	if (errors.length > 0) return fail("Some products can't be sold.", 409, { errors });
	const cart = recalculate({ ...base, items: priced }, await readPricingPolicy(ctx));
	if (cart.total.amount <= 0) return fail("The total must be more than zero.", 400);

	// Vendors' shares, exactly as online checkout works them out.
	let allocations: PaymentProviderSplitAllocation[] | undefined;
	let platformRemainderMinor: number | undefined;
	if (cart.items.some((item) => item.vendorId)) {
		try {
			const plan = await computeProviderSplit(ctx, cart, provider.id);
			allocations = plan.allocations;
			platformRemainderMinor = plan.platformRemainderMinor;
		} catch (err) {
			return fail(err instanceof Error ? err.message : "The vendor split couldn't be worked out.", 409);
		}
	}

	// One hold per staff member: starting again (Retry) replaces the hold of
	// their earlier, unpaid attempt rather than reserving the stock twice.
	const orderDraftId = randomId();
	const previous = await ctx.kv.get<string>(holdKey(staff.id));
	if (previous) await releaseLock(ctx, previous);
	if (stockEntries.length > 0) {
		await createLock(ctx, newLock(orderDraftId, sessionId, stockEntries, { ttlMs: HOLD_TTL_MS }));
	}
	await ctx.kv.set(holdKey(staff.id), orderDraftId);

	// The order is made from this cart. Its session names the sale's retry
	// chain, not the seller, so a late payment for an attempt the seller
	// retried and was paid for is held as a duplicate, and another sale by
	// the same seller never is. The hold keeps the seller's session, so a
	// new sale isn't refused for stock their earlier attempt still holds.
	const createdAt = new Date().toISOString();
	const snapshot: CheckoutDraftSnapshot = {
		cart: {
			...cart,
			sessionId: `counter-sale:${retryChain ?? orderDraftId}`,
			checkoutStartedAt: createdAt,
		},
		ttlMs: HOLD_TTL_MS,
		createdAt,
		providerId: provider.id,
		channel: "in_person",
		soldBy: staff.id,
		...(sellerLabel(staff) ? { soldByName: sellerLabel(staff) } : {}),
	};
	await ctx.kv.set(draftKey(orderDraftId), snapshot);

	let started: StartInPersonPaymentResult;
	try {
		// Checked in counterProvider.
		const start = provider.startInPersonPayment as NonNullable<
			PaymentProvider["startInPersonPayment"]
		>;
		started = await start(
			ctx,
			{
				orderDraftId,
				amount: cart.total.amount,
				currency,
				customer: { email: payerEmail, ...(phone ? { phone } : {}) },
				method: input.method,
				...(allocations ? { allocations } : {}),
				...(platformRemainderMinor !== undefined ? { platformRemainderMinor } : {}),
				// The same draft metadata as online checkout.
				metadata: {
					orderDraftId,
					sessionId,
					siteUrl: ctx.site.url,
					checkoutMode: "hosted",
					kind: "payment",
					channel: "in_person",
				},
				...(input.method.type === "link" ? linkReturnUrl(ctx, orderDraftId) : {}),
			},
			credentials,
		);
		if (input.method.type === "link" && !isPaymentPage(started.paymentUrl)) {
			throw new Error("it returned no payment page");
		}
	} catch (err) {
		await releaseLock(ctx, orderDraftId);
		await ctx.kv.delete(draftKey(orderDraftId));
		if (isCurrencyNotSupportedError(err)) {
			return fail(`${provider.label} can't take payments in ${err.currency}.`, 400);
		}
		const message = err instanceof Error ? err.message : String(err);
		ctx.log.warn("Counter sale: the provider refused to start the payment", {
			providerId: provider.id,
			orderDraftId,
			error: message,
		});
		// No customer email was entered, so the shop's or the seller's stood
		// in, and the provider refused it (a dev sign-in's `dev@emdash.local`,
		// say).
		if (!input.customerEmail && refusesEmail(message)) {
			return fail(
				shopEmail
					? `Enter the customer's email to take this payment; ${provider.label} refused the shop email in Settings.`
					: "Enter the customer's email to take this payment, or add a shop email for walk-in sales in Settings.",
				400,
			);
		}
		return fail(`${provider.label} couldn't start the payment: ${message}`, 502);
	}

	// The link goes to the customer's email when staff entered one.
	let linkEmailed: boolean | undefined;
	if (
		input.method.type === "link" &&
		started.status === "pending" &&
		started.paymentUrl &&
		input.customerEmail
	) {
		linkEmailed = await sendCounterPaymentLink(ctx, {
			to: input.customerEmail,
			url: started.paymentUrl,
			total: cart.total,
		});
	}

	const record: CounterSaleRecord = {
		orderDraftId,
		providerId: provider.id,
		method: input.method.type,
		paymentReference: started.paymentReference,
		...(input.method.type === "link" && started.paymentUrl ? { paymentUrl: started.paymentUrl } : {}),
		...(linkEmailed !== undefined ? { linkEmailed } : {}),
		amount: cart.total.amount,
		currency,
		soldBy: staff.id,
		startedAt: snapshot.createdAt,
		status: "pending",
		retryChain: retryChain ?? orderDraftId,
	};
	await ctx.kv.set(draftKey(orderDraftId), {
		...snapshot,
		checkoutReference: started.paymentReference,
	});
	await ctx.kv.set(counterKey(orderDraftId), record);

	if (started.status === "failed") {
		return json({
			...publicRecord(await settleFailed(ctx, record, "declined", started.reason)),
			total: cart.total,
		});
	}
	// A provider that confirms at once still goes through the status check,
	// so the order is created in one place.
	const current = started.status === "succeeded" ? await checkStatus(ctx, record) : record;
	return json({ ...publicRecord(current), total: cart.total });
}

/** Where the provider's page sends the customer once they have paid. */
function linkReturnUrl(ctx: PluginContext, orderDraftId: string): { returnUrl?: string } {
	try {
		return { returnUrl: `${getPublicSiteUrl(ctx)}/thank-you/${encodeURIComponent(orderDraftId)}` };
	} catch {
		// No public site URL: the provider shows its own confirmation.
		return {};
	}
}

/** Only an https page may become the QR code and the shared link. */
function isPaymentPage(url: string | undefined): url is string {
	if (!url || url.length > 2048) return false;
	try {
		return new URL(url).protocol === "https:";
	} catch {
		return false;
	}
}

// ────────────────────────────────────────────────────────────────────────────
// Status
// ────────────────────────────────────────────────────────────────────────────

function publicRecord(record: CounterSaleRecord) {
	return {
		orderDraftId: record.orderDraftId,
		status: record.status,
		method: record.method,
		amount: record.amount,
		currency: record.currency,
		// The link "expires with the sale": shown only while it waits. A late
		// payment through it still becomes the order (see checkStatus).
		...(record.status === "pending" && record.paymentUrl ? { paymentUrl: record.paymentUrl } : {}),
		...(record.linkEmailed !== undefined ? { linkEmailed: record.linkEmailed } : {}),
		...(record.failure ? { failure: record.failure } : {}),
		...(record.reason ? { reason: record.reason } : {}),
		...(record.orderId ? { orderId: record.orderId } : {}),
		...(record.orderNumber ? { orderNumber: record.orderNumber } : {}),
	};
}

async function settleFailed(
	ctx: PluginContext,
	record: CounterSaleRecord,
	failure: "declined" | "timed_out",
	reason?: string,
): Promise<CounterSaleRecord> {
	// The draft stays, so a payment that still lands late becomes the order
	// (through the webhook, or the status check asking again); only the
	// stock is let go.
	await releaseLock(ctx, record.orderDraftId);
	const failed: CounterSaleRecord = {
		...record,
		status: "failed",
		failure,
		...(reason ? { reason } : {}),
	};
	await ctx.kv.set(counterKey(record.orderDraftId), failed);
	return failed;
}

async function markPaid(
	ctx: PluginContext,
	record: CounterSaleRecord,
	order: { id: string; orderNumber: string },
): Promise<CounterSaleRecord> {
	// A late payment after a time-out: drop the failure, the customer paid.
	const { failure: _failure, reason: _reason, ...rest } = record;
	const paid: CounterSaleRecord = {
		...rest,
		status: "paid",
		orderId: order.id,
		orderNumber: order.orderNumber,
	};
	await ctx.kv.set(counterKey(record.orderDraftId), paid);
	return paid;
}

function timedOut(record: CounterSaleRecord): boolean {
	return Date.now() - Date.parse(record.startedAt) > COUNTER_TIMEOUT_MS;
}

async function checkStatus(
	ctx: PluginContext,
	record: CounterSaleRecord,
): Promise<CounterSaleRecord> {
	if (record.status === "paid") return record;

	// The webhook may already have created the order. A late payment after a
	// timeout still counts: the customer paid.
	const existing = await findOrderByPaymentIntent(ctx, record.paymentReference);
	if (existing) return markPaid(ctx, record, existing);
	// A declined phone prompt is final. A timed-out sale, or any terminal
	// sale (a card can still be tapped after we stop waiting), is asked about
	// again so a late payment still becomes the order.
	const recheck =
		record.status === "pending" || record.failure === "timed_out" || record.method === "terminal";
	if (!recheck) return record;
	const settled = record.status === "failed";

	// The same check as a hosted payment on its return page: the provider's
	// answer must match this sale's reference, amount and currency.
	let verified: Awaited<ReturnType<typeof verifyHostedCheckoutPayment>>;
	try {
		verified = await verifyHostedCheckoutPayment(ctx, {
			providerId: record.providerId,
			draftId: record.orderDraftId,
			checkoutReference: record.paymentReference,
			amountMinor: record.amount,
			currency: record.currency,
		});
	} catch (err) {
		ctx.log.warn("Counter sale: status check failed; still waiting", {
			orderDraftId: record.orderDraftId,
			error: err instanceof Error ? err.message : String(err),
		});
		return !settled && timedOut(record) ? settleFailed(ctx, record, "timed_out") : record;
	}

	if (verified.status === "verified") {
		await settleVerifiedHostedPayment(ctx, verified.payment, undefined);
		const order =
			(await findOrderByPaymentIntent(ctx, verified.payment.paymentReference)) ??
			(await findOrderByPaymentIntent(ctx, record.paymentReference));
		return order ? markPaid(ctx, record, order) : record;
	}
	if (verified.status === "review") {
		// Left for the webhook and for staff to look at; no order from here.
		ctx.log.warn("Counter sale: the provider's answer doesn't match the sale", {
			orderDraftId: record.orderDraftId,
			reason: verified.reason,
		});
	}
	if (settled) return record;
	// On the provider's page a customer whose card is declined can try
	// another card or channel, so a link sale waits until it times out.
	if (verified.status === "failed" && record.method !== "link") {
		return settleFailed(ctx, record, "declined", verified.reason);
	}
	return timedOut(record) ? settleFailed(ctx, record, "timed_out") : record;
}

// ────────────────────────────────────────────────────────────────────────────
// Setup + products
// ────────────────────────────────────────────────────────────────────────────

async function idleMinutes(ctx: PluginContext): Promise<number> {
	const value = await ctx.kv.get<number>("settings:counterIdleMinutes");
	return typeof value === "number" && Number.isInteger(value) && value >= 1
		? value
		: DEFAULT_COUNTER_IDLE_MINUTES;
}

async function setup(ctx: PluginContext, req: Request): Promise<Response> {
	const requested = await shopCurrency(ctx, new URL(req.url).searchParams.get("currency"));
	const common = {
		idleMinutes: await idleMinutes(ctx),
		shopName: ctx.site.name ?? "",
		// Where the shop is: national phone numbers are read as this country's.
		country: ((await ctx.kv.get<string>("settings:storeCountry")) ?? "KE").toUpperCase(),
	};
	const resolved = await counterProvider(ctx);
	if (typeof resolved === "string") {
		return json({
			available: false,
			message: resolved,
			currency: requested,
			currencies: [],
			...common,
			methods: [],
			splitMethods: [],
			terminals: [],
		});
	}
	const { provider, credentials } = resolved;
	const currencies = await counterCurrencies(ctx, provider);
	// The asked-for currency when the counter can sell in it, else the
	// default (or the first that can).
	const currency = currencies.includes(requested)
		? requested
		: (currencies[0] ?? (await defaultCurrency(ctx)));
	const methods = methodsFor(provider, currency);
	let terminals: Array<{ id: string; name: string }> = [];
	let terminalMessage: string | undefined;
	if (methods.includes("terminal") && provider.listTerminals) {
		try {
			terminals = await provider.listTerminals(ctx, credentials);
		} catch (err) {
			terminalMessage = `Couldn't list your terminals: ${err instanceof Error ? err.message : String(err)}`;
		}
	}
	// Terminals are offered only when the provider lists some.
	const offered = methods.filter((m) => m !== "terminal" || terminals.length > 0);
	return json({
		available: true,
		providerId: provider.id,
		providerLabel: provider.label,
		currency,
		currencies,
		...common,
		methods: offered,
		// What a sale with a vendor's product may use.
		splitMethods: offered.filter((m) => (provider.inPersonSplitMethods ?? []).includes(m)),
		terminals,
		...(terminalMessage ? { terminalMessage } : {}),
	});
}

async function listProducts(ctx: PluginContext, req: Request): Promise<Response> {
	if (!ctx.content?.list) return json({ items: [] });
	const url = new URL(req.url);
	const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 100);
	const currency = await shopCurrency(ctx, url.searchParams.get("currency"));
	// Vendors' products only when a method can split the payment.
	const resolved = await counterProvider(ctx);
	const vendorsSellable =
		typeof resolved !== "string" &&
		methodsFor(resolved.provider, currency).some((m) =>
			(resolved.provider.inPersonSplitMethods ?? []).includes(m),
		);
	// Scans at most 200 products, like the low-stock widget.
	const result = await ctx.content.list("products", { limit: 200 });
	const items = [];
	for (const row of result.items) {
		const status = (row as { status?: string }).status;
		if (status !== undefined && status !== "published") continue;
		const fields = normalizeProductFields(row.data as Record<string, unknown>);
		if (q && !fields.title.toLowerCase().includes(q)) continue;
		if (notSoldAtCounter(fields, vendorsSellable)) continue;
		const price = resolvePrice({ product: fields, variant: null, currency });
		if (!price) continue;
		const stamp = recordStamp(row);
		items.push({
			productId: row.id,
			title: fields.title,
			price: price.unit,
			stockQuantity: isTrackedProduct(fields)
				? await readLiveOnHand(ctx, row.id, {
						contentQuantity: fields.stockQuantity,
						...(stamp ? { baselineAt: stamp } : {}),
					})
				: null,
			...(fields.vendorId ? { vendor: true } : {}),
		});
		if (items.length >= 50) break;
	}
	return json({ items, currency });
}

export const counterRoutes = {
	"admin/counter/setup": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await counterSalesOn(ctx))) return notFound();
			if (!seller(routeCtx)) return notAllowed();
			return setup(ctx, routeCtx.request);
		},
	},
	"admin/counter/products": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await counterSalesOn(ctx))) return notFound();
			if (!seller(routeCtx)) return notAllowed();
			return listProducts(ctx, routeCtx.request);
		},
	},
	"admin/counter/sale": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await counterSalesOn(ctx))) return notFound();
			const staff = seller(routeCtx);
			if (!staff) return notAllowed();
			return startSale(ctx, routeCtx, staff);
		},
	},
	"admin/counter/status": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await counterSalesOn(ctx))) return notFound();
			if (!seller(routeCtx)) return notAllowed();
			const draft = new URL(routeCtx.request.url).searchParams.get("draft") ?? "";
			if (!DRAFT_ID_RE.test(draft)) return fail("Missing or invalid draft id", 400);
			const record = await ctx.kv.get<CounterSaleRecord>(counterKey(draft));
			if (!record) return fail("No counter sale with that id", 404);
			return json(publicRecord(await checkStatus(ctx, record)));
		},
	},
};
