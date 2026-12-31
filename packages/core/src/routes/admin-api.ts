import { orderItemFromStorage } from "../orders/order-item-storage";
/**
 * Admin backend API — every page + widget in `admin/entry.tsx` calls
 * routes declared here via `usePluginAPI()` (which auto-prefixes the
 * plugin id). No `public: true` — these routes are admin-auth-gated by
 * the emdash session middleware.
 *
 * Naming: `admin/<resource>[/:id][/:action]`. Path params are parsed out
 * of the request URL since emdash routes match the final path fragment.
 */

import type { PluginContext, RouteContext, StorageCollection } from "emdash";
import { normalizeCurrencyList } from "../data/currencies";
import { putLedgerEntry } from "../inventory/ledger";
import {
	availableOnHand,
	getStockLevels,
	isTrackedProduct,
	loadTrackedBaseline,
	observePublishedQuantity,
	recordStamp,
	setLiveOnHand,
	stockLevelId,
} from "../inventory/stock";
import { type Money, add, money, sub, zero } from "../money";
import { emitOrderCancelled, emitOrderRefundedStatus } from "../orders/integration-events";
import { refundOrder } from "../orders/refund";
import {
	InvalidOrderTransitionError,
	OrderNotFoundError,
	OrderStockHoldError,
	applyOrderStatusChange,
} from "../orders/transition";
import {
	type PaymentProvider,
	getPaymentProvider,
	isRefundRefusedError,
	isSubscriptionActionRefusedError,
	listPaymentProviders,
	loadPaymentProviderCredentials,
	providerCheckoutStyles,
	providerCredentialSetting,
} from "../payment-provider";
import { normalizeProductFields } from "../products/normalize";
import { recomputeSummary } from "../reviews/moderate";
import { moderateReview } from "../reviews/moderate";
import {
	MASKED_SECRET_PREFIX,
	SECRET_SETTINGS_KEYS,
	SETTINGS_KEYS,
	validateSettings,
	validateSettingsKey,
} from "../settings/schema";
import { BUILTIN_SKIN_IDS, listUploadedSkins } from "../skins/store";
import type { StripeClientOptions } from "../stripe/client";
import { call as stripeCall } from "../stripe/client";
import { listSubscriptionInvoiceRefunds } from "../subscriptions/invoice-refunds";
import {
	cancel,
	keep,
	pause,
	providerCanKeep,
	providerCanResume,
	resume,
} from "../subscriptions/lifecycle";
import type {
	Coupon,
	Customer,
	Order,
	OrderItem,
	PickupDetails,
	Refund,
	Review,
	ShippingClass,
	ShippingMethod,
	ShippingMethodConfig,
	ShippingZone,
	ShippingZoneLocation,
	Subscription,
	TaxRate,
	Vendor,
	VendorPaymentAccount,
	VendorPayout,
} from "../types";
import { decrementForOrderItem, OversoldError } from "../inventory/decrement";
import { restoreOrderItems } from "../inventory/restore";
import { issueGrantsForOrder } from "../downloads/grant";
import {
	type UnconfirmedRefund,
	clearUnconfirmedRefund,
	loadUnconfirmedRefund,
	markRefundUnconfirmed,
} from "../orders/refund-unconfirmed";
import { sendReviewRequest } from "../emails";
import {
	createVendorRecord,
	findVendorByEmail,
	getVendor,
	startOnboarding,
} from "../vendors/onboarding";
import { checkPayoutCountry } from "../vendors/payout-country";
import { vendorSellBlock } from "../vendors/readiness";
import {
	applicationsStore,
	approveApplication,
	declineApplication,
	getApplication,
} from "../vendors/applications";
import { sendSettingsLink } from "../vendors/settings-token";
import { parseShippingRules, storeCurrencies } from "../vendors/shipping";
import { randomId } from "../util/ids";
import { regionCode } from "../data/regions";
import { areaError, parseAreaList, tidyArea } from "../shipping/areas";
import {
	calculateRates,
	checkedRegion,
	methodsForAddress,
	zoneMatchReason,
} from "../shipping/calculate";
import {
	isPlausiblePostcode,
	parsePostcodeEntry,
	POSTCODE_MAX_ENTRIES,
} from "../shipping/postcodes";
import { syncPayoutsFromStripe } from "../vendors/payouts";
import { EDITOR_ROUTE_PERMISSION } from "./route-permissions";
import { adminVariantRoutes } from "./admin-variants";

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function getCtx(routeCtx: RouteContext, _ctx?: PluginContext): PluginContext {
	return (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
}

function pathParts(req: Request): string[] {
	return new URL(req.url).pathname.split("/").filter(Boolean);
}

function lastAfter(parts: string[], token: string, offset = 1): string | undefined {
	const idx = parts.lastIndexOf(token);
	return idx === -1 ? undefined : parts[idx + offset];
}

/**
 * Read a query parameter, falling back to the path segment that follows
 * `token` for backward compatibility with any lingering clients that still
 * use REST-style `/admin/…/:id[/…]` URLs.
 *
 * Emdash's plugin route registry performs an exact match on the full path,
 * so the static keys below (e.g. `admin/orders/refund`) do not naturally
 * match path-parameterised URLs. New callers must pass `?id=…`; the path
 * fallback is a safety net and is expected to be a dead-code branch.
 */
function queryOrPath(
	req: Request,
	queryKey: string,
	pathToken: string,
	offset = 1,
): string | undefined {
	const url = new URL(req.url);
	const q = url.searchParams.get(queryKey);
	if (q && q.length > 0) return q;
	return lastAfter(pathParts(req), pathToken, offset);
}

const STRIPE_SECRET_KEY = /^(sk|rk)_(test|live)_[A-Za-z0-9]+$/;

async function loadStripeClient(ctx: PluginContext): Promise<StripeClientOptions | null> {
	const secret = await ctx.kv.get<string>("settings:stripeSecretKey");
	if (!secret) return null;
	return { secretKey: secret };
}

async function requireConnectEnabled(ctx: PluginContext): Promise<boolean> {
	return (await ctx.kv.get<boolean>("settings:connectEnabled")) === true;
}

/**
 * Vendor routes are useful when either Stripe Connect is on or a registered
 * provider can split a payment across vendor accounts (Flutterwave
 * subaccounts). The Stripe-only onboarding, refresh and payout routes still
 * require Connect itself.
 */
async function requireVendorRoutesEnabled(ctx: PluginContext): Promise<boolean> {
	if (await requireConnectEnabled(ctx)) return true;
	return listPaymentProviders().some((provider) => provider.capabilities?.splits === true);
}

function connectOffResponse(): Response {
	return json(
		{
			error: "marketplace_disabled",
			message:
				"Multi-vendor marketplace is disabled. Enable Stripe Connect in Settings to use vendor routes.",
		},
		409,
	);
}

function vendorRoutesOffResponse(): Response {
	return json(
		{
			error: "marketplace_disabled",
			message:
				"Multi-vendor marketplace is disabled. Enable Stripe Connect, or install a payment provider that supports split payments, to use vendor routes.",
		},
		409,
	);
}

function storeOf<T>(ctx: PluginContext, name: string): StorageCollection<T> {
	return (ctx.storage as unknown as Record<string, StorageCollection<T>>)[
		name
	] as StorageCollection<T>;
}

// ────────────────────────────────────────────────────────────────────────────
// Admin-only actions — refunds and payment settings
// ────────────────────────────────────────────────────────────────────────────

/** EmDash's `Role.ADMIN`. Plugin routes see the caller's role as a number. */
const EMDASH_ADMIN_ROLE = 50;

/**
 * Routes Editors may call declare `EDITOR_ROUTE_PERMISSION`; EmDash lets them
 * through for every method. Their handlers check for an Admin before a
 * refund, a payment setting, a vendor payout or a subscription change.
 * Routes that are Admin-only throughout declare no permission, so EmDash's
 * `plugins:manage` default refuses Editors before the handler runs.
 * No `ctx.user` means we can't tell who is asking, so the answer is no.
 */
function isAdmin(routeCtx: RouteContext): boolean {
	const role = routeCtx.user?.role;
	return typeof role === "number" && role >= EMDASH_ADMIN_ROLE;
}

function adminOnly(message: string): Response {
	return json({ error: { code: "ADMIN_ONLY", message } }, 403);
}

/** Settings that pick or reach the payment provider: admin-only. */
const PAYMENT_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>([
	"paymentProvider",
	"checkoutMode",
	"stripeSecretKey",
	"stripePublishableKey",
	"stripeWebhookSecret",
]);

function isPaymentSetting(key: string): boolean {
	return PAYMENT_SETTINGS_KEYS.has(key) || providerCredentialSetting(key) !== undefined;
}

/**
 * Turning the multi-vendor marketplace on and the platform's cut of each
 * vendor payout: admin-only, like the other vendor payout changes.
 */
const VENDOR_PAYOUT_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>([
	"connectEnabled",
	"connectPlatformFeePercent",
	"stripeConnectWebhookSecret",
	"vendorApplications",
]);

/** Which skin the storefront wears, and who may preview others: admin-only. */
const SKIN_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>([
	"storefrontSkin",
	"allowSkinPreview",
]);

/**
 * The storefront's wording, including checkout and order emails: admin-only,
 * so an Editor cannot reword what shoppers are told about paying.
 */
const STOREFRONT_TEXT_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>(["storefrontText"]);
/** Shared secret for authorised extensions: admin-only. */
const EXTENSION_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>(["extensionSecret"]);

/** Skin ids a `storefrontSkin` setting may name: built-in plus uploaded. */
async function knownSkinIds(ctx: PluginContext): Promise<Set<string>> {
	const ids = new Set(BUILTIN_SKIN_IDS);
	for (const s of await listUploadedSkins(ctx)) ids.add(s.id);
	return ids;
}

/**
 * Turning counter sales on, how soon the counter closes and the email a
 * walk-in sale gives the provider: admin-only.
 */
const COUNTER_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>([
	"counterSalesEnabled",
	"counterIdleMinutes",
	"storeEmail",
]);

// ────────────────────────────────────────────────────────────────────────────
// Settings — GET/POST with secret masking (validation lives in settings/schema)
// ────────────────────────────────────────────────────────────────────────────

function secretHint(value: unknown): string {
	if (typeof value !== "string" || value.length < 4) return MASKED_SECRET_PREFIX;
	return `${MASKED_SECRET_PREFIX}${value.slice(-4)}`;
}

/** Only https URLs and image data URIs may reach an <img src>. */
function safeLogo(logo: string | undefined): string | null {
	if (!logo) return null;
	return /^https:\/\//i.test(logo) || /^data:image\/(svg\+xml|png|webp|jpeg);/i.test(logo)
		? logo
		: null;
}

/** A registered non-Stripe provider's credential setting, for validation. */
function providerCredentialSpec(key: string): { prefixes?: readonly string[] } | undefined {
	return providerCredentialSetting(key)?.spec;
}

/**
 * `paymentProvider` must name a provider registered on this server. The
 * schema only checks its shape (it can't see the registry), so without this
 * a typo or a provider whose package isn't imported would save and then
 * fail at checkout.
 */
function unregisteredProviderError(value: unknown): string | null {
	if (typeof value !== "string" || getPaymentProvider(value)) return null;
	const registered = listPaymentProviders()
		.map((p) => p.id)
		.join(", ");
	return `paymentProvider "${value}" is not a registered payment provider. Registered: ${registered}. Import the provider's package in a server module first.`;
}

function isSecretSetting(key: string): boolean {
	return SECRET_SETTINGS_KEYS.has(key) || providerCredentialSetting(key) !== undefined;
}

async function secretStatus(ctx: PluginContext, key: string) {
	const v = await ctx.kv.get(`settings:${key}`);
	const isSet = typeof v === "string" && v.length > 0;
	return { isSet, hint: isSet ? secretHint(v) : null };
}

/**
 * Registered providers for the admin picker: Stripe first (its fields are
 * the fixed Stripe settings), then each other provider with its declared
 * credential fields and whether each secret is set. Never the secrets.
 */
/**
 * The countries a provider's account look-up covers, as upper-case ISO-2
 * codes, or null when it covers every country (or the provider has none).
 */
function payoutVerificationCountries(provider: PaymentProvider): string[] | null {
	if (typeof provider.resolvePayoutAccount !== "function") return null;
	const countries = provider.payoutVerificationCountries;
	if (!Array.isArray(countries)) return null;
	return countries
		.filter((c): c is string => typeof c === "string" && /^[A-Za-z]{2}$/.test(c))
		.map((c) => c.toUpperCase());
}

async function providerSettingsRows(ctx: PluginContext) {
	const rows: Array<Record<string, unknown>> = [];
	for (const provider of listPaymentProviders()) {
		const card = {
			id: provider.id,
			label: provider.label,
			description: provider.description ?? null,
			logo: safeLogo(provider.logo),
			brandColour: /^#[0-9a-f]{6}$/i.test(provider.brandColour ?? "") ? provider.brandColour : null,
		};
		if (provider.id === "stripe") {
			rows.unshift(card);
			continue;
		}
		rows.push({
			...card,
			credentialFields: provider.credentialFields ?? {},
			capabilities: provider.capabilities ?? {},
			checkoutStyles: providerCheckoutStyles(provider),
			canCheckConnection: typeof provider.checkConnection === "function",
			payoutOnboarding: typeof provider.createPayoutAccount === "function",
			payoutVerification: typeof provider.resolvePayoutAccount === "function",
			payoutVerificationCountries: payoutVerificationCountries(provider),
			secrets: {
				secretKey: await secretStatus(ctx, `${provider.id}SecretKey`),
				webhookSecret: await secretStatus(ctx, `${provider.id}WebhookSecret`),
				...(provider.credentialFields?.publicKey
					? { publicKey: await secretStatus(ctx, `${provider.id}PublicKey`) }
					: {}),
			},
		});
	}
	return rows;
}

// ────────────────────────────────────────────────────────────────────────────
// Handlers
// ────────────────────────────────────────────────────────────────────────────

async function queryOrders(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const status = url.searchParams.get("status");
	const paymentStatus = url.searchParams.get("paymentStatus");
	const currency = url.searchParams.get("currency");
	const channel = url.searchParams.get("channel");
	const email = url.searchParams.get("email")?.trim().toLowerCase();
	const from = url.searchParams.get("from");
	const to = url.searchParams.get("to");
	const minTotalRaw = url.searchParams.get("minTotal");
	const maxTotalRaw = url.searchParams.get("maxTotal");
	const cursor = url.searchParams.get("cursor") ?? undefined;
	const limit = Math.min(
		100,
		Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50),
	);

	// Indexed filters go through `where` so the storage engine can use the
	// index; free-form filters (email, currency, total range, date range)
	// are applied post-fetch since they're not part of the storage schema.
	const where: Record<string, string | { gte?: string; lte?: string }> = {};
	if (status) where.status = status;
	if (paymentStatus) where.paymentStatus = paymentStatus;
	if (from || to) {
		const range: { gte?: string; lte?: string } = {};
		if (from) range.gte = from;
		// Date-only `to` ("2026-04-19") would exclude same-day orders whose
		// ISO createdAt includes a time component. Extend to end of day.
		if (to) range.lte = /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to;
		where.createdAt = range;
	}

	try {
		// Only include `where` if it has properties; older EmDash versions
		// might not handle empty where clauses consistently.
		const hasWhere = Object.keys(where).length > 0;
		// CRITICAL: Do NOT use `orderBy` on Postgres — EmDash generates
		// `->>` JSON path extraction on TEXT columns which triggers
		// "operator does not exist: text ->> unknown". Fetch without
		// orderBy and sort in JS. Works on D1/SQLite and Postgres.
		const result = await storeOf<Order>(ctx, "orders").query({
			...(hasWhere ? { where } : {}),
			limit,
			...(cursor ? { cursor } : {}),
		});
		let items = result.items.map((r) => ({ ...(r.data as Order), id: r.id }));
		// Sort by createdAt desc in JS (replaces SQL ORDER BY)
		items.sort((a, b) => {
			const dateA = new Date(a.createdAt).getTime();
			const dateB = new Date(b.createdAt).getTime();
			return dateB - dateA; // desc
		});
		if (currency) items = items.filter((o) => o.currency === currency);
		// Unset channel means the online shop (orders from before counter sales).
		if (channel === "in_person") items = items.filter((o) => o.channel === "in_person");
		if (channel === "online") items = items.filter((o) => o.channel !== "in_person");
		if (email) {
			items = items.filter((o) => o.customerEmail.toLowerCase().includes(email));
		}
		const minTotal = minTotalRaw ? Number.parseInt(minTotalRaw, 10) : null;
		const maxTotal = maxTotalRaw ? Number.parseInt(maxTotalRaw, 10) : null;
		if (Number.isFinite(minTotal ?? Number.NaN)) {
			items = items.filter((o) => o.total.amount >= (minTotal ?? 0));
		}
		if (Number.isFinite(maxTotal ?? Number.NaN)) {
			items = items.filter((o) => o.total.amount <= (maxTotal ?? 0));
		}
		return json({ items, cursor: result.cursor, hasMore: result.hasMore });
	} catch (err) {
		ctx.log.error("queryOrders failed", {
			error: err instanceof Error ? err.message : String(err),
			where,
			hasWhere: Object.keys(where).length > 0,
		});
		return json(
			{
				error: "query_failed",
				message:
					err instanceof Error ? err.message : "Could not query orders — please contact support",
			},
			500,
		);
	}
}

async function getOrderDetail(
	ctx: PluginContext,
	orderId: string,
	canRefund: boolean,
): Promise<Response> {
	const order = await storeOf<Order>(ctx, "orders").get(orderId);
	if (!order) return json({ error: "Order not found" }, 404);
	const items = (
		await storeOf<OrderItem>(ctx, "order_items").query({
			where: { orderId },
			limit: 200,
		})
	).items.map((r) => orderItemFromStorage(r.id, r.data as OrderItem));
	const refunds = (
		await storeOf<Refund>(ctx, "refunds").query({
			where: { orderId },
			limit: 100,
		})
	).items.map((r) => ({ ...(r.data as Refund), id: r.id }));
	const duplicateOf = await loadDuplicateOf(ctx, order);
	return json({
		order: { ...order, id: orderId },
		items,
		refunds,
		canRefund,
		unconfirmedRefund: await loadUnconfirmedRefund(ctx, orderId),
		...(duplicateOf ? { duplicateOf } : {}),
	});
}

/** The first order a late duplicate payment repeats, when it still exists. */
async function loadDuplicateOf(
	ctx: PluginContext,
	order: Order,
): Promise<{ id: string; orderNumber: string } | null> {
	const firstId = order.metadata?.duplicateOfOrderId;
	if (typeof firstId !== "string" || firstId === "") return null;
	try {
		const first = await storeOf<Order>(ctx, "orders").get(firstId);
		return first ? { id: firstId, orderNumber: first.orderNumber } : null;
	} catch (err) {
		// The notice falls back to "an earlier order"; the page still loads.
		ctx.log.warn("Could not load the order a duplicate repeats", {
			orderId: order.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return null;
	}
}

async function postOrderRefund(
	ctx: PluginContext,
	orderId: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const input = (routeCtx.input ?? {}) as {
		amount?: number;
		currency?: string;
		reason?: string;
		restock?: boolean;
		refundRequestId?: string;
		lineItemRefunds?: Array<{
			orderItemId: string;
			quantity: number;
			amount: number;
			currency: string;
		}>;
	};
	if (typeof input.amount !== "number" || !input.currency) {
		return json({ error: "amount (minor units) and currency required" }, 400);
	}
	if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
		return json({ error: "amount must be a whole number of minor units above 0" }, 400);
	}
	const requestedRefundId =
		typeof input.refundRequestId === "string" ? input.refundRequestId.trim() : "";
	if (requestedRefundId && !/^[A-Za-z0-9:_-]{1,200}$/.test(requestedRefundId)) {
		return json(
			{ error: "refundRequestId must be 1–200 letters, digits, colons, underscores or hyphens" },
			400,
		);
	}
	const order = await storeOf<Order>(ctx, "orders").get(orderId);
	if (!order) return json({ error: "Order not found" }, 404);
	const refundRequestId = requestedRefundId || `refund:${orderId}:${randomId()}`;
	const held = await loadUnconfirmedRefund(ctx, orderId);
	if (
		held &&
		(held.refundRequestId !== refundRequestId ||
			held.amount !== input.amount ||
			held.currency !== input.currency)
	) {
		// Another refund for this order may already have gone through: settle
		// that one before any other is sent.
		return refundUnconfirmed(held);
	}
	// A retry of the held refund that leaves out its lines sends the held ones.
	const lineItemRefunds = input.lineItemRefunds ?? held?.lineItemRefunds;
	try {
		const refund = await refundOrder(ctx, {
			orderId,
			amount: money(input.currency, input.amount),
			...(input.reason ? { reason: input.reason } : {}),
			...(input.restock ? { restock: true } : {}),
			...(lineItemRefunds
				? {
						lineItemRefunds: lineItemRefunds.map((li) => ({
							orderItemId: li.orderItemId,
							quantity: li.quantity,
							amount: money(li.currency, li.amount),
						})),
					}
				: {}),
			idempotencyKey: refundRequestId,
		});
		if (held) await releaseHold(ctx, orderId, refundRequestId);
		return json({ refund });
	} catch (err) {
		if (isRefundRefusedError(err)) {
			if (held) await releaseHold(ctx, orderId, refundRequestId);
			return json({ error: { code: "REFUND_REFUSED", message: err.message } }, 422);
		}
		const marker: UnconfirmedRefund = held ?? {
			refundRequestId,
			amount: input.amount,
			currency: input.currency,
			...(input.reason ? { reason: input.reason } : {}),
			...(input.restock ? { restock: true } : {}),
			...(lineItemRefunds ? { lineItemRefunds } : {}),
			at: new Date().toISOString(),
		};
		ctx.log.warn("Refund outcome unconfirmed; holding the order until it is checked", {
			orderId,
			refundRequestId,
			error: err instanceof Error ? err.message : String(err),
		});
		try {
			if (!held) await markRefundUnconfirmed(ctx, orderId, marker);
		} catch (markErr) {
			ctx.log.error("Could not record the unconfirmed refund", {
				orderId,
				refundRequestId,
				error: markErr instanceof Error ? markErr.message : String(markErr),
			});
		}
		return refundUnconfirmed(marker);
	}
}

/**
 * Ends the hold once its refund is recorded or refused. A failure here leaves
 * the hold in place, which is safe: the next retry of the same id settles it
 * again. So it's logged, not allowed to change the answer.
 */
async function releaseHold(
	ctx: PluginContext,
	orderId: string,
	refundRequestId: string,
): Promise<void> {
	try {
		await clearUnconfirmedRefund(ctx, orderId);
	} catch (err) {
		ctx.log.error("Could not clear the unconfirmed refund hold", {
			orderId,
			refundRequestId,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

/**
 * Lets an admin end a hold whose refund will never settle: a provider that
 * keeps failing, an error the provider can't be asked about again, or a
 * provider refund recorded on another order. The admin checks the provider's
 * dashboard first; discarding doesn't refund anything or undo a refund. The
 * request names the held refund, so a hold that changed in the meantime is
 * left alone.
 */
async function discardRefundHold(
	ctx: PluginContext,
	orderId: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const { refundRequestId } = (routeCtx.input ?? {}) as { refundRequestId?: unknown };
	if (typeof refundRequestId !== "string" || !refundRequestId.trim()) {
		return json({ error: "refundRequestId required" }, 400);
	}
	const held = await loadUnconfirmedRefund(ctx, orderId);
	if (!held) return json({ unconfirmedRefund: null });
	if (held.refundRequestId !== refundRequestId.trim()) return refundUnconfirmed(held);
	await clearUnconfirmedRefund(ctx, orderId);
	ctx.log.warn("Unconfirmed refund hold discarded by an admin", {
		orderId,
		refundRequestId: held.refundRequestId,
		amount: held.amount,
		currency: held.currency,
		heldSince: held.at,
		userId: (routeCtx as { user?: { id?: string } }).user?.id,
	});
	return json({ unconfirmedRefund: null });
}

const REFUNDED_STATUSES: ReadonlySet<Order["status"]> = new Set<Order["status"]>([
	"refunded",
	"partially-refunded",
]);

/** 409 for a refund whose outcome isn't known yet; the card keeps it locked. */
function refundUnconfirmed(marker: UnconfirmedRefund): Response {
	return json(
		{
			error: {
				code: "REFUND_UNCONFIRMED",
				message:
					"We couldn't confirm whether this refund went through. Check its status before refunding again.",
				refundRequestId: marker.refundRequestId,
				amount: marker.amount,
				currency: marker.currency,
				...(marker.reason ? { reason: marker.reason } : {}),
				...(marker.restock ? { restock: true } : {}),
			},
		},
		409,
	);
}

async function postOrderStatus(
	ctx: PluginContext,
	orderId: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const body = (routeCtx.input ?? {}) as {
		status?: Order["status"];
		trackingNumber?: string;
		trackingCarrier?: string;
		trackingUrl?: string;
		tracking?: Order["tracking"];
	};
	if (!body.status) return json({ error: "status required" }, 400);
	// A refunded status should come from a real refund. Only an admin can
	// set one by hand (for a refund made in the provider's dashboard).
	if (REFUNDED_STATUSES.has(body.status) && !isAdmin(routeCtx)) {
		return adminOnly("Only an admin can mark an order refunded.");
	}
	const tracking = parseTrackingInput(body);
	try {
		const { order, previous } = await applyOrderStatusChange(ctx, orderId, body.status, {
			...(tracking ? { tracking } : {}),
		});
		if (previous.status !== "cancelled" && order.status === "cancelled") {
			await emitOrderCancelled(ctx, order);
		}
		if (
			previous.status !== order.status &&
			REFUNDED_STATUSES.has(order.status) &&
			!REFUNDED_STATUSES.has(previous.status)
		) {
			await emitOrderRefundedStatus(ctx, order);
		}
		return json({ order });
	} catch (err) {
		if (err instanceof OrderNotFoundError) {
			return json({ error: "Order not found" }, 404);
		}
		if (err instanceof InvalidOrderTransitionError) {
			return json({ error: err.message }, 400);
		}
		if (err instanceof OrderStockHoldError) {
			return json({ error: err.message }, 409);
		}
		return json({ error: err instanceof Error ? err.message : "Invalid transition" }, 400);
	}
}

function parseTrackingInput(body: {
	trackingNumber?: string;
	trackingCarrier?: string;
	trackingUrl?: string;
	tracking?: Order["tracking"];
}): Order["tracking"] | undefined {
	if (body.tracking && typeof body.tracking === "object") {
		return {
			...(typeof body.tracking.carrier === "string" ? { carrier: body.tracking.carrier } : {}),
			...(typeof body.tracking.trackingNumber === "string"
				? { trackingNumber: body.tracking.trackingNumber }
				: {}),
			...(typeof body.tracking.trackingUrl === "string"
				? { trackingUrl: body.tracking.trackingUrl }
				: {}),
		};
	}
	const trackingNumber = typeof body.trackingNumber === "string" ? body.trackingNumber.trim() : "";
	const carrier = typeof body.trackingCarrier === "string" ? body.trackingCarrier.trim() : "";
	const trackingUrl = typeof body.trackingUrl === "string" ? body.trackingUrl.trim() : "";
	if (!trackingNumber && !carrier && !trackingUrl) return undefined;
	return {
		...(carrier ? { carrier } : {}),
		...(trackingNumber ? { trackingNumber } : {}),
		...(trackingUrl ? { trackingUrl } : {}),
	};
}

async function queryCustomers(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const search = url.searchParams.get("search")?.trim().toLowerCase();
	const from = url.searchParams.get("from");
	const to = url.searchParams.get("to");
	const cursor = url.searchParams.get("cursor") ?? undefined;
	const limit = Math.min(
		200,
		Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "100", 10) || 100),
	);

	const where: Record<string, string | { gte?: string; lte?: string }> = {};
	if (from || to) {
		const range: { gte?: string; lte?: string } = {};
		if (from) range.gte = from;
		if (to) range.lte = /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to;
		where.createdAt = range;
	}

	try {
		const hasWhere = Object.keys(where).length > 0;
		// Omit orderBy to avoid Postgres "text ->> unknown" error
		const result = await storeOf<Customer>(ctx, "customers").query({
			...(hasWhere ? { where } : {}),
			limit,
			...(cursor ? { cursor } : {}),
		});
		let items = result.items.map((r) => ({ ...(r.data as Customer), id: r.id }));
		// Sort by createdAt desc in JS
		items.sort((a, b) => {
			const dateA = new Date(a.createdAt).getTime();
			const dateB = new Date(b.createdAt).getTime();
			return dateB - dateA;
		});
		if (search) {
			items = items.filter(
				(c) =>
					c.email.toLowerCase().includes(search) ||
					(c.firstName ?? "").toLowerCase().includes(search) ||
					(c.lastName ?? "").toLowerCase().includes(search),
			);
		}
		return json({ items, cursor: result.cursor, hasMore: result.hasMore });
	} catch (err) {
		ctx.log.error("queryCustomers failed", {
			error: err instanceof Error ? err.message : String(err),
		});
		return json(
			{
				error: "query_failed",
				message:
					err instanceof Error ? err.message : "Could not query customers — please contact support",
			},
			500,
		);
	}
}

async function getCustomerDetail(ctx: PluginContext, customerId: string): Promise<Response> {
	const customer = await storeOf<Customer>(ctx, "customers").get(customerId);
	if (!customer) return json({ error: "Customer not found" }, 404);
	const [orders, subs] = await Promise.all([
		storeOf<Order>(ctx, "orders").query({
			where: { customerId },
			orderBy: { createdAt: "desc" },
			limit: 50,
		}),
		storeOf<Subscription>(ctx, "subscriptions").query({
			where: { customerId },
			limit: 50,
		}),
	]);
	return json({
		customer: { ...customer, id: customerId },
		orders: orders.items.map((r) => ({ ...(r.data as Order), id: r.id })),
		subscriptions: subs.items.map((r) =>
			adminSubscriptionRow({ ...(r.data as Subscription), id: r.id }),
		),
	});
}

async function listCoupons(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const status = url.searchParams.get("status");
	const cursor = url.searchParams.get("cursor") ?? undefined;
	const result = await storeOf<Coupon>(ctx, "coupons").query({
		...(status ? { where: { status } } : {}),
		orderBy: { createdAt: "desc" },
		limit: 100,
		...(cursor ? { cursor } : {}),
	});
	return json({
		items: result.items.map((r) => ({ ...(r.data as Coupon), id: r.id })),
		cursor: result.cursor,
		hasMore: result.hasMore,
	});
}

/**
 * The owner a coupon write leaves it with: a body with no `vendorId` keeps
 * the owner, and an empty one makes the coupon the platform's.
 */
function couponOwner(input: Partial<Coupon>, existing: Coupon | null): string | undefined {
	return input.vendorId === undefined ? existing?.vendorId : input.vendorId || undefined;
}

/**
 * Why a coupon write is refused over its owner, or null. Only an Admin may
 * give a coupon an owner or touch a coupon that has one, and the owner must
 * be a vendor of this store.
 */
async function couponOwnerRefusal(
	ctx: PluginContext,
	routeCtx: RouteContext,
	existing: Coupon | null,
): Promise<Response | null> {
	const owner = couponOwner((routeCtx.input ?? {}) as Partial<Coupon>, existing);
	if ((owner || existing?.vendorId) && !isAdmin(routeCtx)) {
		return adminOnly("Only an admin can set a coupon's owner or change a vendor's coupon.");
	}
	if (
		owner &&
		owner !== existing?.vendorId &&
		(typeof owner !== "string" || !(await getVendor(ctx, owner)))
	) {
		return json({ error: "The coupon's owner is not a vendor of this store." }, 400);
	}
	return null;
}

const DISCOUNT_TYPES: readonly string[] = [
	"percent_cart",
	"fixed_cart",
	"percent_product",
	"fixed_product",
	"free_shipping",
];

/**
 * Why a new coupon's fields cannot be stored, or null. A field left out, or
 * sent empty, takes the default `upsertCoupon` gives it.
 */
export function couponInputError(input: Record<string, unknown>): string | null {
	const has = (key: string) => input[key] !== undefined && input[key] !== null && input[key] !== "";
	const wholeNumber = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
	const amount = (value: unknown) =>
		typeof value === "object" &&
		value !== null &&
		wholeNumber((value as Money).amount) &&
		typeof (value as Money).currency === "string";

	if (typeof input.code !== "string" || !input.code.trim()) return "code required";
	for (const key of ["description", "currency"]) {
		if (has(key) && typeof input[key] !== "string") return `${key} must be text`;
	}
	if (has("discountType") && !DISCOUNT_TYPES.includes(input.discountType as string)) {
		return `discountType must be one of ${DISCOUNT_TYPES.join(", ")}`;
	}
	if (has("discountValue")) {
		const value = input.discountValue;
		const percent = !has("discountType") || String(input.discountType).startsWith("percent_");
		if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
			return "discountValue must be a number, 0 or more";
		}
		if (percent ? value > 100 : !Number.isSafeInteger(value)) {
			return percent
				? "discountValue is a percentage, at most 100"
				: "discountValue must be a whole number of minor units";
		}
	}
	if (has("status") && input.status !== "active" && input.status !== "inactive") {
		return "status must be active or inactive";
	}
	for (const key of ["startsAt", "endsAt"]) {
		if (has(key) && (typeof input[key] !== "string" || Number.isNaN(Date.parse(input[key])))) {
			return `${key} must be a date`;
		}
	}
	for (const key of ["minAmount", "maxAmount"]) {
		if (has(key) && !amount(input[key])) {
			return `${key} must be an amount in minor units with its currency`;
		}
	}
	for (const key of ["includedProductIds", "excludedProductIds"]) {
		const ids = input[key];
		if (has(key) && !(Array.isArray(ids) && ids.every((id) => typeof id === "string"))) {
			return `${key} must be a list of product ids`;
		}
	}
	for (const key of ["usageLimit", "usageLimitPerCustomer"]) {
		if (has(key) && !wholeNumber(input[key])) return `${key} must be a whole number, 0 or more`;
	}
	for (const key of ["excludeSaleItems", "individualUse"]) {
		if (has(key) && typeof input[key] !== "boolean") return `${key} must be true or false`;
	}
	return null;
}

export async function upsertCoupon(
	ctx: PluginContext,
	input: Partial<Coupon> & { code: string },
	couponId?: string,
): Promise<Coupon> {
	const now = new Date().toISOString();
	const id = couponId ?? randomId();
	const existing = couponId ? await storeOf<Coupon>(ctx, "coupons").get(couponId) : null;
	const vendorId = couponOwner(input, existing);
	const record: Coupon = {
		id,
		code: input.code.toUpperCase(),
		...(vendorId ? { vendorId } : {}),
		...(input.description ? { description: input.description } : {}),
		discountType: input.discountType ?? existing?.discountType ?? "percent_cart",
		discountValue: input.discountValue ?? existing?.discountValue ?? 0,
		...(input.currency ? { currency: input.currency } : {}),
		status: input.status ?? existing?.status ?? "active",
		...(input.startsAt ? { startsAt: input.startsAt } : {}),
		...(input.endsAt ? { endsAt: input.endsAt } : {}),
		...(input.minAmount ? { minAmount: input.minAmount } : {}),
		...(input.maxAmount ? { maxAmount: input.maxAmount } : {}),
		...(input.includedProductIds ? { includedProductIds: input.includedProductIds } : {}),
		...(input.excludedProductIds ? { excludedProductIds: input.excludedProductIds } : {}),
		excludeSaleItems: input.excludeSaleItems ?? false,
		...(input.usageLimit !== undefined ? { usageLimit: input.usageLimit } : {}),
		...(input.usageLimitPerCustomer !== undefined
			? { usageLimitPerCustomer: input.usageLimitPerCustomer }
			: {}),
		usageCount: existing?.usageCount ?? 0,
		individualUse: input.individualUse ?? existing?.individualUse ?? false,
		createdAt: existing?.createdAt ?? now,
		updatedAt: now,
	};
	await storeOf<Coupon>(ctx, "coupons").put(id, record);
	return record;
}

async function listShippingZones(ctx: PluginContext): Promise<Response> {
	const zones = await storeOf<ShippingZone>(ctx, "shipping_zones").query({
		orderBy: { order: "asc" },
		limit: 200,
	});
	const methods = await storeOf<ShippingMethod>(ctx, "shipping_methods").query({
		limit: 500,
	});
	const classes = await storeOf<ShippingClass>(ctx, "shipping_classes").query({
		limit: 100,
	});
	return json({
		zones: zones.items.map((r) => ({ ...(r.data as ShippingZone), id: r.id })),
		methods: methods.items.map((r) => ({
			...(r.data as ShippingMethod),
			id: r.id,
		})),
		classes: classes.items.map((r) => ({
			...(r.data as ShippingClass),
			id: r.id,
		})),
	});
}

/**
 * "Check an address": which zone an address matches, why, and the options a
 * shopper there would be offered in each currency the shop sells in. Uses
 * checkout's own matching (`methodsForAddress`, `calculateRates`) and writes
 * nothing. Rates are for an empty basket, so a weight-based rate is its base
 * price and free shipping with a minimum is not among them.
 */
async function checkShippingAddress(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	// "" when left out, `null` when not text.
	const text = (key: string): string | null => {
		const value = input[key];
		if (value === undefined || value === null) return "";
		return typeof value === "string" ? value.trim() : null;
	};
	const country = text("country")?.toUpperCase() ?? "";
	if (!/^[A-Z]{2}$/.test(country)) {
		return json({ error: "country must be a 2-letter ISO-3166 code" }, 400);
	}
	const region = text("region");
	if (region === null || region.length > 64) {
		return json({ error: "region must be a short text code" }, 400);
	}
	const postalCode = text("postalCode");
	if (postalCode === null || !isPlausiblePostcode(postalCode)) {
		return json({ error: "postalCode must be up to 16 letters, digits, spaces or hyphens" }, 400);
	}
	const area = text("area");
	if (area === null) return json({ error: "area must be text" }, 400);
	const badArea = areaError(area);
	if (badArea) return json({ error: `area ${badArea}` }, 400);

	const zones = (
		await storeOf<ShippingZone>(ctx, "shipping_zones").query({ limit: 200 })
	).items.map((r) => ({ ...(r.data as ShippingZone), id: r.id }));
	const methods = (
		await storeOf<ShippingMethod>(ctx, "shipping_methods").query({ limit: 500 })
	).items.map((r) => ({ ...(r.data as ShippingMethod), id: r.id }));
	const address = {
		firstName: "",
		lastName: "",
		line1: "",
		city: tidyArea(area),
		region: checkedRegion(country, region, zones),
		postalCode,
		country,
	};
	const match = methodsForAddress(address, zones, methods);
	if (!match) return json({ address, zone: null, reason: null, currencies: [] });

	const currencies = new Set<string>(
		normalizeCurrencyList((await ctx.kv.get<unknown>("settings:enabledCurrencies")) ?? []),
	);
	// A cart starts in the default currency, or USD when none is saved.
	const fallback = await ctx.kv.get<string>("settings:defaultCurrency");
	currencies.add(typeof fallback === "string" && fallback ? fallback.toUpperCase() : "USD");
	return json({
		address,
		zone: { id: match.zone.id, name: match.zone.name },
		reason: zoneMatchReason(address, match.zone),
		currencies: [...currencies].sort().map((currency) => ({
			currency,
			options: calculateRates({ items: [], currency, methods: match.methods }),
		})),
	});
}

async function listTaxRates(ctx: PluginContext): Promise<Response> {
	const result = await storeOf<TaxRate>(ctx, "tax_rates").query({
		orderBy: { priority: "asc" },
		limit: 500,
	});
	return json({
		items: result.items.map((r) => ({ ...(r.data as TaxRate), id: r.id })),
	});
}

function validateTaxRateInput(
	input: Record<string, unknown>,
	partial = false,
): { ok: true; value: Partial<TaxRate> } | { ok: false; error: string } {
	const out: Partial<TaxRate> = {};
	if (!partial || input.country !== undefined) {
		if (typeof input.country !== "string" || !/^[A-Z]{2}$/.test(input.country)) {
			return { ok: false, error: "country must be a 2-letter ISO-3166 code" };
		}
		out.country = input.country as TaxRate["country"];
	}
	if (input.region !== undefined && input.region !== null) {
		if (typeof input.region !== "string") {
			return { ok: false, error: "region must be a string" };
		}
		out.region = input.region as TaxRate["region"];
	}
	if (input.postalCode !== undefined && input.postalCode !== null) {
		if (typeof input.postalCode !== "string") {
			return { ok: false, error: "postalCode must be a string" };
		}
		out.postalCode = input.postalCode;
	}
	if (!partial || input.taxClass !== undefined) {
		if (typeof input.taxClass !== "string" || input.taxClass.trim() === "") {
			return { ok: false, error: "taxClass is required" };
		}
		out.taxClass = input.taxClass.trim();
	}
	if (!partial || input.rate !== undefined) {
		if (
			typeof input.rate !== "number" ||
			!Number.isFinite(input.rate) ||
			input.rate < 0 ||
			input.rate > 100
		) {
			return { ok: false, error: "rate must be a number between 0 and 100" };
		}
		out.rate = input.rate;
	}
	if (!partial || input.name !== undefined) {
		if (typeof input.name !== "string" || input.name.trim() === "") {
			return { ok: false, error: "name is required" };
		}
		out.name = input.name.trim();
	}
	if (input.compound !== undefined) {
		if (typeof input.compound !== "boolean") {
			return { ok: false, error: "compound must be a boolean" };
		}
		out.compound = input.compound;
	}
	if (input.appliesToShipping !== undefined) {
		if (typeof input.appliesToShipping !== "boolean") {
			return { ok: false, error: "appliesToShipping must be a boolean" };
		}
		out.appliesToShipping = input.appliesToShipping;
	}
	if (input.priority !== undefined) {
		if (
			typeof input.priority !== "number" ||
			!Number.isFinite(input.priority) ||
			!Number.isInteger(input.priority)
		) {
			return { ok: false, error: "priority must be an integer" };
		}
		out.priority = input.priority;
	}
	return { ok: true, value: out };
}

async function postTaxRate(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	const validated = validateTaxRateInput(input);
	if (!validated.ok) return json({ error: validated.error }, 400);
	const id = randomId();
	const row: TaxRate = {
		id,
		country: validated.value.country as TaxRate["country"],
		...(validated.value.region ? { region: validated.value.region } : {}),
		...(validated.value.postalCode ? { postalCode: validated.value.postalCode } : {}),
		taxClass: validated.value.taxClass as string,
		rate: validated.value.rate as number,
		name: validated.value.name as string,
		compound: validated.value.compound ?? false,
		appliesToShipping: validated.value.appliesToShipping ?? false,
		priority: validated.value.priority ?? 0,
	};
	await storeOf<TaxRate>(ctx, "tax_rates").put(id, row);
	return json({ rate: row }, 201);
}

async function patchTaxRate(
	ctx: PluginContext,
	id: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const store = storeOf<TaxRate>(ctx, "tax_rates");
	const current = (await store.get(id)) as TaxRate | null;
	if (!current) return json({ error: "Tax rate not found" }, 404);
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	const validated = validateTaxRateInput(input, true);
	if (!validated.ok) return json({ error: validated.error }, 400);
	const next: TaxRate = { ...current, ...validated.value, id };
	await store.put(id, next);
	return json({ rate: next });
}

async function deleteTaxRate(ctx: PluginContext, id: string): Promise<Response> {
	const store = storeOf<TaxRate>(ctx, "tax_rates");
	const current = await store.get(id);
	if (!current) return json({ error: "Tax rate not found" }, 404);
	await store.delete(id);
	return json({ ok: true });
}

// ────────────────────────────────────────────────────────────────────────────
// Shipping CRUD
// ────────────────────────────────────────────────────────────────────────────

/**
 * A location's postcode entries, normalised (see `shipping/postcodes`), or
 * the first entry that is not a postcode, prefix or range.
 */
function validateZonePostcodes(
	country: string,
	input: unknown,
): { ok: true; value: string[] } | { ok: false; error: string } {
	if (!Array.isArray(input) || input.some((p) => typeof p !== "string")) {
		return { ok: false, error: `${country}: postcodes must be an array of strings` };
	}
	const entries = (input as string[]).filter((p) => p.trim() !== "");
	if (entries.length > POSTCODE_MAX_ENTRIES) {
		return {
			ok: false,
			error: `${country}: list at most ${POSTCODE_MAX_ENTRIES} postcodes per country`,
		};
	}
	const out: string[] = [];
	for (const raw of entries) {
		const parsed = parsePostcodeEntry(raw);
		if (!parsed.ok) return { ok: false, error: `${country}: ${parsed.error}` };
		if (!out.includes(parsed.value)) out.push(parsed.value);
	}
	return { ok: true, value: out };
}

function validateShippingZone(
	input: Record<string, unknown>,
	partial = false,
): { ok: true; value: Partial<ShippingZone> } | { ok: false; error: string } {
	const out: Partial<ShippingZone> = {};
	if (!partial || input.name !== undefined) {
		if (typeof input.name !== "string" || input.name.trim() === "") {
			return { ok: false, error: "name is required" };
		}
		out.name = input.name.trim();
	}
	if (!partial || input.locations !== undefined) {
		if (!Array.isArray(input.locations)) {
			return { ok: false, error: "locations must be an array" };
		}
		const locations: ShippingZoneLocation[] = [];
		for (const loc of input.locations) {
			if (
				!loc ||
				typeof loc !== "object" ||
				typeof (loc as { country?: unknown }).country !== "string"
			) {
				return { ok: false, error: "each location needs a country code" };
			}
			const l = loc as {
				country: string;
				regions?: unknown;
				postcodes?: unknown;
				areas?: unknown;
			};
			if (!/^[A-Z]{2}$/.test(l.country)) {
				return {
					ok: false,
					error: `country must be a 2-letter ISO-3166 code (got '${l.country}')`,
				};
			}
			const location: ShippingZoneLocation = { country: l.country };
			if (l.regions !== undefined) {
				if (!Array.isArray(l.regions) || l.regions.some((r) => typeof r !== "string")) {
					return { ok: false, error: "regions must be an array of strings" };
				}
				// Stored as codes, so "Lagos" and "NG-LA" both save as `LA`.
				const regions = [
					...new Set(
						(l.regions as string[]).map((r) => regionCode(l.country, r)).filter(Boolean),
					),
				];
				if (regions.length > 0) location.regions = regions;
			}
			if (l.postcodes !== undefined) {
				const postcodes = validateZonePostcodes(l.country, l.postcodes);
				if (!postcodes.ok) return postcodes;
				if (postcodes.value.length > 0) location.postcodes = postcodes.value;
			}
			if (l.areas !== undefined) {
				const areas = parseAreaList(l.areas);
				if (!areas.ok) return { ok: false, error: `${l.country}: ${areas.error}` };
				if (areas.value.length > 0) location.areas = areas.value;
			}
			locations.push(location);
		}
		out.locations = locations;
	}
	if (input.order !== undefined) {
		if (
			typeof input.order !== "number" ||
			!Number.isFinite(input.order) ||
			!Number.isInteger(input.order)
		) {
			return { ok: false, error: "order must be an integer" };
		}
		out.order = input.order;
	}
	return { ok: true, value: out };
}

async function postShippingZone(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	const v = validateShippingZone(input);
	if (!v.ok) return json({ error: v.error }, 400);
	const id = randomId();
	const now = new Date().toISOString();
	const row: ShippingZone = {
		id,
		name: v.value.name as string,
		locations: v.value.locations ?? [],
		order: v.value.order ?? 0,
		createdAt: now,
		updatedAt: now,
	};
	await storeOf<ShippingZone>(ctx, "shipping_zones").put(id, row);
	return json({ zone: row }, 201);
}

async function patchShippingZone(
	ctx: PluginContext,
	id: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const store = storeOf<ShippingZone>(ctx, "shipping_zones");
	const current = (await store.get(id)) as ShippingZone | null;
	if (!current) return json({ error: "Zone not found" }, 404);
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	const v = validateShippingZone(input, true);
	if (!v.ok) return json({ error: v.error }, 400);
	const next: ShippingZone = {
		...current,
		...v.value,
		id,
		updatedAt: new Date().toISOString(),
	};
	await store.put(id, next);
	return json({ zone: next });
}

async function deleteShippingZone(ctx: PluginContext, id: string): Promise<Response> {
	const store = storeOf<ShippingZone>(ctx, "shipping_zones");
	const current = await store.get(id);
	if (!current) return json({ error: "Zone not found" }, 404);
	// Zones own methods; fail fast if any method still references this zone
	// rather than leaving orphaned methods in the store.
	// Use fetch+filter instead of .where — EmDash's where clause building
	// breaks on Postgres (syntax error near "=").
	const methods = await storeOf<ShippingMethod>(ctx, "shipping_methods").query({
		limit: 500,
	});
	const zoneHasMethods = methods.items.some((r) => (r.data as ShippingMethod).zoneId === id);
	if (zoneHasMethods) {
		return json(
			{
				error: "Zone still has methods — delete the methods first or move them to another zone.",
			},
			409,
		);
	}
	await store.delete(id);
	return json({ ok: true });
}

function validateShippingMethod(
	input: Record<string, unknown>,
	partial = false,
): { ok: true; value: Partial<ShippingMethod> } | { ok: false; error: string } {
	const out: Partial<ShippingMethod> = {};
	if (!partial || input.zoneId !== undefined) {
		if (typeof input.zoneId !== "string" || input.zoneId.trim() === "") {
			return { ok: false, error: "zoneId is required" };
		}
		out.zoneId = input.zoneId;
	}
	if (!partial || input.title !== undefined) {
		if (typeof input.title !== "string" || input.title.trim() === "") {
			return { ok: false, error: "title is required" };
		}
		out.title = input.title.trim();
	}
	if (!partial || input.type !== undefined) {
		if (
			input.type !== "flat_rate" &&
			input.type !== "free_shipping" &&
			input.type !== "local_pickup" &&
			input.type !== "weight_based"
		) {
			return {
				ok: false,
				error: "type must be one of flat_rate | free_shipping | local_pickup | weight_based",
			};
		}
		out.type = input.type;
	}
	if (input.enabled !== undefined) {
		if (typeof input.enabled !== "boolean") {
			return { ok: false, error: "enabled must be a boolean" };
		}
		out.enabled = input.enabled;
	}
	if (input.payOnDelivery !== undefined) {
		if (typeof input.payOnDelivery !== "boolean") {
			return { ok: false, error: "payOnDelivery must be a boolean" };
		}
		out.payOnDelivery = input.payOnDelivery;
	}
	if (input.order !== undefined) {
		if (
			typeof input.order !== "number" ||
			!Number.isFinite(input.order) ||
			!Number.isInteger(input.order)
		) {
			return { ok: false, error: "order must be an integer" };
		}
		out.order = input.order;
	}
	if (!partial || input.config !== undefined) {
		if (input.config === null || typeof input.config !== "object") {
			return { ok: false, error: "config is required" };
		}
		const config = input.config as ShippingMethodConfig;
		if (config.type === "local_pickup") {
			const pickup = validatePickupDetails((config as { pickup?: unknown }).pickup);
			if (!pickup.ok) return pickup;
			const { pickup: _raw, ...rest } = config;
			out.config = {
				...rest,
				...(Object.keys(pickup.value).length > 0 ? { pickup: pickup.value } : {}),
			};
		} else {
			out.config = config;
		}
	}
	return { ok: true, value: out };
}

/** Longest text the merchant can store for each pickup field. */
export const PICKUP_FIELD_LIMITS = {
	location: 300,
	instructions: 1000,
	hours: 300,
} as const;

/**
 * Pickup details are plain text shown to shoppers. Drop control characters,
 * keep line breaks, trim, and refuse anything over its limit. Angle brackets
 * are kept as typed ("Gate <B>", "<5 min walk"): every place that shows the
 * text escapes it (receipt email, checkout, admin).
 */
function plainText(value: string): string {
	return (
		value
			.replace(/\r\n?/g, "\n")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
			.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "")
			.replace(/\n{3,}/g, "\n\n")
			.trim()
	);
}

function validatePickupDetails(
	raw: unknown,
): { ok: true; value: PickupDetails } | { ok: false; error: string } {
	if (raw === undefined || raw === null) return { ok: true, value: {} };
	if (typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "pickup must be an object" };
	}
	const value: PickupDetails = {};
	for (const field of Object.keys(PICKUP_FIELD_LIMITS) as Array<keyof PickupDetails>) {
		const v = (raw as Record<string, unknown>)[field];
		if (v === undefined || v === null) continue;
		if (typeof v !== "string") return { ok: false, error: `pickup.${field} must be text` };
		const text = plainText(v);
		if (text.length > PICKUP_FIELD_LIMITS[field]) {
			return {
				ok: false,
				error: `pickup.${field} must be ${PICKUP_FIELD_LIMITS[field]} characters or fewer`,
			};
		}
		if (text) value[field] = text;
	}
	return { ok: true, value };
}

async function postShippingMethod(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	const v = validateShippingMethod(input);
	if (!v.ok) return json({ error: v.error }, 400);
	const id = randomId();
	const row: ShippingMethod = {
		id,
		zoneId: v.value.zoneId as string,
		title: v.value.title as string,
		type: v.value.type as ShippingMethod["type"],
		enabled: v.value.enabled ?? true,
		order: v.value.order ?? 0,
		config: v.value.config as ShippingMethodConfig,
		...(v.value.payOnDelivery ? { payOnDelivery: true } : {}),
	};
	await storeOf<ShippingMethod>(ctx, "shipping_methods").put(id, row);
	return json({ method: row }, 201);
}

async function patchShippingMethod(
	ctx: PluginContext,
	id: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const store = storeOf<ShippingMethod>(ctx, "shipping_methods");
	const current = (await store.get(id)) as ShippingMethod | null;
	if (!current) return json({ error: "Method not found" }, 404);
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	const v = validateShippingMethod(input, true);
	if (!v.ok) return json({ error: v.error }, 400);
	const next: ShippingMethod = { ...current, ...v.value, id };
	await store.put(id, next);
	return json({ method: next });
}

async function deleteShippingMethod(ctx: PluginContext, id: string): Promise<Response> {
	const store = storeOf<ShippingMethod>(ctx, "shipping_methods");
	const current = await store.get(id);
	if (!current) return json({ error: "Method not found" }, 404);
	await store.delete(id);
	return json({ ok: true });
}

function validateShippingClass(
	input: Record<string, unknown>,
	partial = false,
): { ok: true; value: Partial<ShippingClass> } | { ok: false; error: string } {
	const out: Partial<ShippingClass> = {};
	if (!partial || input.slug !== undefined) {
		if (typeof input.slug !== "string" || input.slug.trim() === "") {
			return { ok: false, error: "slug is required" };
		}
		if (!/^[a-z0-9][a-z0-9-_]*$/i.test(input.slug.trim())) {
			return {
				ok: false,
				error: "slug must be alphanumeric (plus - and _)",
			};
		}
		out.slug = input.slug.trim().toLowerCase();
	}
	if (!partial || input.name !== undefined) {
		if (typeof input.name !== "string" || input.name.trim() === "") {
			return { ok: false, error: "name is required" };
		}
		out.name = input.name.trim();
	}
	if (input.description !== undefined && input.description !== null) {
		if (typeof input.description !== "string") {
			return { ok: false, error: "description must be a string" };
		}
		out.description = input.description;
	}
	return { ok: true, value: out };
}

async function postShippingClass(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	const v = validateShippingClass(input);
	if (!v.ok) return json({ error: v.error }, 400);
	const id = randomId();
	const row: ShippingClass = {
		id,
		slug: v.value.slug as string,
		name: v.value.name as string,
		...(v.value.description !== undefined ? { description: v.value.description } : {}),
	};
	try {
		await storeOf<ShippingClass>(ctx, "shipping_classes").put(id, row);
	} catch (err) {
		// Unique index violation on `slug` lands here.
		return json(
			{
				error: err instanceof Error ? err.message : "Could not create class",
			},
			409,
		);
	}
	return json({ class: row }, 201);
}

async function patchShippingClass(
	ctx: PluginContext,
	id: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const store = storeOf<ShippingClass>(ctx, "shipping_classes");
	const current = (await store.get(id)) as ShippingClass | null;
	if (!current) return json({ error: "Class not found" }, 404);
	const input = (routeCtx.input ?? {}) as Record<string, unknown>;
	const v = validateShippingClass(input, true);
	if (!v.ok) return json({ error: v.error }, 400);
	const next: ShippingClass = { ...current, ...v.value, id };
	try {
		await store.put(id, next);
	} catch (err) {
		return json(
			{
				error: err instanceof Error ? err.message : "Could not update class",
			},
			409,
		);
	}
	return json({ class: next });
}

async function deleteShippingClass(ctx: PluginContext, id: string): Promise<Response> {
	const store = storeOf<ShippingClass>(ctx, "shipping_classes");
	const current = await store.get(id);
	if (!current) return json({ error: "Class not found" }, 404);
	await store.delete(id);
	return json({ ok: true });
}

/** How the admin can cancel a subscription: at period end, at once, or either. */
type SubscriptionCancelOption = "at_period_end" | "immediate";

/**
 * A subscription as the admin sees it: the provider's label, how it can be
 * cancelled and whether a cancelled one can be resumed. The provider's
 * token stays on the server.
 */
type AdminSubscriptionRow = Omit<Subscription, "providerSubscriptionToken"> & {
	providerLabel: string;
	cancelOptions: SubscriptionCancelOption[];
	canResume: boolean;
	canKeep: boolean;
};

function adminSubscriptionRow(sub: Subscription): AdminSubscriptionRow {
	const { providerSubscriptionToken: _token, ...row } = sub;
	const providerId = sub.providerId ?? "stripe";
	const provider = getPaymentProvider(providerId);
	if (providerId === "stripe") {
		return {
			...row,
			providerLabel: provider?.label ?? "Stripe",
			cancelOptions: ["at_period_end", "immediate"],
			canResume: true,
			canKeep: true,
		};
	}
	return {
		...row,
		providerLabel: provider?.label ?? providerId,
		cancelOptions:
			provider?.capabilities?.subscriptionCancel === "period_end"
				? ["at_period_end"]
				: ["immediate"],
		canResume: providerCanResume(sub),
		canKeep: providerCanKeep(sub),
	};
}

async function listSubscriptions(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const status = url.searchParams.get("status");
	const email = url.searchParams.get("email")?.trim().toLowerCase();
	const productId = url.searchParams.get("productId");
	const from = url.searchParams.get("from");
	const to = url.searchParams.get("to");
	const cursor = url.searchParams.get("cursor") ?? undefined;
	const limit = Math.min(
		100,
		Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50),
	);

	const where: Record<string, string | { gte?: string; lte?: string }> = {};
	if (status) where.status = status;
	if (from || to) {
		const range: { gte?: string; lte?: string } = {};
		if (from) range.gte = from;
		if (to) range.lte = to;
		where.createdAt = range;
	}

	try {
		const hasWhere = Object.keys(where).length > 0;
		// Omit orderBy to avoid Postgres "text ->> unknown" error
		const result = await storeOf<Subscription>(ctx, "subscriptions").query({
			...(hasWhere ? { where } : {}),
			limit,
			...(cursor ? { cursor } : {}),
		});
		let items = result.items.map((r) => ({
			...(r.data as Subscription),
			id: r.id,
		}));
		// Sort by createdAt desc in JS
		items.sort((a, b) => {
			const dateA = new Date(a.createdAt).getTime();
			const dateB = new Date(b.createdAt).getTime();
			return dateB - dateA;
		});
		if (productId) items = items.filter((s) => s.productId === productId);
		if (email) {
			// Email lookup requires joining customers; fetch the affected set
			// lazily to avoid a full customer scan.
			const customerIds = Array.from(new Set(items.map((s) => s.customerId)));
			const customers = await Promise.all(
				customerIds.map(async (id) => {
					const c = await storeOf<Customer>(ctx, "customers").get(id);
					return [id, c?.email?.toLowerCase() ?? ""] as const;
				}),
			);
			const emailById = new Map(customers);
			items = items.filter((s) => (emailById.get(s.customerId) ?? "").includes(email));
		}
		return json({
			items: items.map(adminSubscriptionRow),
			cursor: result.cursor,
			hasMore: result.hasMore,
		});
	} catch (err) {
		ctx.log.error("listSubscriptions failed", {
			error: err instanceof Error ? err.message : String(err),
		});
		return json(
			{
				error: "query_failed",
				message:
					err instanceof Error
						? err.message
						: "Could not query subscriptions — please contact support",
			},
			500,
		);
	}
}

async function postSubscriptionAction(
	ctx: PluginContext,
	subscriptionId: string,
	action: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const client = (await loadStripeClient(ctx)) ?? undefined;
	const body = (routeCtx.input ?? {}) as {
		mode?: "immediate" | "at_period_end";
		resumesAt?: number;
	};
	try {
		if (action === "cancel") {
			const updated = await cancel(ctx, {
				subscriptionId,
				mode: body.mode ?? "at_period_end",
				client,
			});
			return json({ stripeStatus: updated.status });
		}
		if (action === "pause") {
			const updated = await pause(ctx, {
				subscriptionId,
				...(body.resumesAt !== undefined ? { resumesAt: body.resumesAt } : {}),
				client,
			});
			return json({ stripeStatus: updated.status });
		}
		if (action === "resume") {
			const updated = await resume(ctx, { subscriptionId, client });
			return json({ stripeStatus: updated.status });
		}
		if (action === "keep") {
			const updated = await keep(ctx, { subscriptionId, client });
			return json({ stripeStatus: updated.status });
		}
		return json({ error: `Unknown action ${action}` }, 400);
	} catch (err) {
		// The provider said no (already inactive, not supported): nothing
		// broke, so tell the admin why instead of answering 500.
		if (isSubscriptionActionRefusedError(err)) {
			return json({ error: err.message, code: err.code }, 409);
		}
		return json({ error: err instanceof Error ? err.message : "Action failed" }, 500);
	}
}

async function listReviews(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const status = url.searchParams.get("status");
	const productId = url.searchParams.get("productId");
	const ratingRaw = url.searchParams.get("rating");
	const verifiedOnly = url.searchParams.get("verifiedOnly") === "true";
	const from = url.searchParams.get("from");
	const to = url.searchParams.get("to");
	const cursor = url.searchParams.get("cursor") ?? undefined;
	const limit = Math.min(
		100,
		Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50),
	);

	const where: Record<string, string | { gte?: string; lte?: string }> = {};
	if (status) where.status = status;
	if (productId) where.productId = productId;
	if (from || to) {
		const range: { gte?: string; lte?: string } = {};
		if (from) range.gte = from;
		if (to) range.lte = to;
		where.createdAt = range;
	}

	try {
		const hasWhere = Object.keys(where).length > 0;
		// Omit orderBy to avoid Postgres "text ->> unknown" error
		const result = await storeOf<Review>(ctx, "reviews").query({
			...(hasWhere ? { where } : {}),
			limit,
			...(cursor ? { cursor } : {}),
		});
		let items = result.items.map((r) => ({ ...(r.data as Review), id: r.id }));
		// Sort by createdAt desc in JS
		items.sort((a, b) => {
			const dateA = new Date(a.createdAt).getTime();
			const dateB = new Date(b.createdAt).getTime();
			return dateB - dateA;
		});
		// Apply post-fetch filters: status default, rating, verifiedOnly
		if (!status) {
			// Default to pending when no status filter was provided
			items = items.filter((r) => r.status === "pending");
		}
		const rating = ratingRaw ? Number.parseInt(ratingRaw, 10) : null;
		if (rating && rating >= 1 && rating <= 5) {
			items = items.filter((r) => r.rating === rating);
		}
		if (verifiedOnly) items = items.filter((r) => r.verifiedPurchase);
		return json({ items, cursor: result.cursor, hasMore: result.hasMore });
	} catch (err) {
		ctx.log.error("listReviews failed", {
			error: err instanceof Error ? err.message : String(err),
		});
		return json(
			{
				error: "query_failed",
				message:
					err instanceof Error ? err.message : "Could not query reviews — please contact support",
			},
			500,
		);
	}
}

async function postReviewModerate(
	ctx: PluginContext,
	reviewId: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const body = (routeCtx.input ?? {}) as {
		status?: Review["status"];
		moderatedByUserId?: string;
	};
	if (!body.status) return json({ error: "status required" }, 400);
	try {
		const updated = await moderateReview(ctx, reviewId, body.status, body.moderatedByUserId);
		if (body.status === "approved" || updated.status === "approved") {
			await recomputeSummary(ctx, updated.productId);
		}
		return json({ review: updated });
	} catch (err) {
		return json({ error: err instanceof Error ? err.message : "Moderation failed" }, 500);
	}
}

function applicationIdOf(routeCtx: RouteContext): string {
	const { id } = (routeCtx.input ?? {}) as { id?: unknown };
	return typeof id === "string" ? id : "";
}

/** One status at a time, newest first, with how many are waiting. */
async function listVendorApplications(ctx: PluginContext, req: Request): Promise<Response> {
	const asked = new URL(req.url).searchParams.get("status");
	const status = asked === "approved" || asked === "declined" ? asked : "pending";
	const store = applicationsStore(ctx);
	const page = await store.query({
		where: { status },
		orderBy: { createdAt: "desc" },
		limit: 100,
	});
	const items = page.items.map((r) => ({ ...r.data, id: r.id }));
	// shortcut: lists the newest 100 of a status; page it when stores get more.
	return json({ items, pending: await store.count({ status: "pending" }) });
}

async function listVendors(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
	const status = url.searchParams.get("status");
	const cursor = url.searchParams.get("cursor") ?? undefined;
	const limit = Math.min(
		200,
		Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50),
	);
	const where: Record<string, string> = {};
	if (status) where.onboardingStatus = status;
	const result = await storeOf<Vendor>(ctx, "vendors").query({
		where,
		orderBy: { createdAt: "desc" },
		limit,
		...(cursor ? { cursor } : {}),
	});
	let items = result.items.map((r) => ({ ...(r.data as Vendor), id: r.id }));
	if (q) {
		items = items.filter(
			(v) =>
				v.name.toLowerCase().includes(q) ||
				v.email.toLowerCase().includes(q) ||
				(v.stripeAccountId ?? "").toLowerCase().includes(q) ||
				Object.values(v.paymentAccounts ?? {}).some((account) =>
					account.accountReference.toLowerCase().includes(q),
				),
		);
	}
	// `sellBlock` is asked without a product, so it never says a vendor has no
	// shipping rule; `shipsPhysical` does.
	const withSellBlock = await Promise.all(
		items.map(async (vendor) => ({
			...vendor,
			sellBlock: await vendorSellBlock(ctx, vendor),
			shipsPhysical: Boolean(vendor.shippingRules?.length),
		})),
	);
	return json({ items: withSellBlock, cursor: result.cursor, hasMore: result.hasMore });
}

async function patchVendor(
	ctx: PluginContext,
	vendorId: string,
	routeCtx: RouteContext,
): Promise<Response> {
	const store = storeOf<Vendor>(ctx, "vendors");
	const current = (await store.get(vendorId)) as Vendor | null;
	if (!current) return json({ error: "Vendor not found" }, 404);
	const input = (routeCtx.input ?? {}) as {
		name?: string;
		platformFeePercent?: number;
		paymentAccount?: PaymentAccountInput;
		paymentAccounts?: PaymentAccountInput[];
		payoutCountry?: string;
		suspended?: boolean;
		shippingRules?: unknown;
	};
	const patch: Partial<Vendor> = {};
	if (input.shippingRules !== undefined) {
		const parsed = parseShippingRules(input.shippingRules, await storeCurrencies(ctx));
		if ("error" in parsed) return json({ error: parsed.error }, 400);
		patch.shippingRules = parsed.rules;
	}
	if (input.suspended !== undefined) {
		if (typeof input.suspended !== "boolean") {
			return json({ error: "suspended must be true or false" }, 400);
		}
		patch.suspended = input.suspended;
	}
	if (typeof input.name === "string") {
		const trimmed = input.name.trim();
		if (!trimmed) return json({ error: "Name cannot be empty" }, 400);
		patch.name = trimmed;
	}
	if (input.platformFeePercent !== undefined) {
		const fee = input.platformFeePercent;
		if (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0 || fee > 100) {
			return json({ error: "platformFeePercent must be between 0 and 100" }, 400);
		}
		patch.platformFeePercent = fee;
	}
	const accountInputs =
		input.paymentAccounts ?? (input.paymentAccount ? [input.paymentAccount] : []);
	if (accountInputs.length > 0) {
		const accounts = { ...(current.paymentAccounts ?? {}) };
		for (const raw of accountInputs) {
			const parsed = parsePaymentAccount(raw);
			if (!parsed.ok) return json({ error: parsed.error }, 400);
			if (!parsed.account) {
				delete accounts[parsed.providerId];
				continue;
			}
			// Saving a vendor resends the accounts they already have; only a
			// new or changed account has to settle the payout country.
			if (accounts[parsed.providerId]?.accountReference !== parsed.account.accountReference) {
				const payout = await checkManualPayoutCountry(
					ctx,
					parsed.providerId,
					current,
					input.payoutCountry,
				);
				if (!payout.ok) return json({ error: payout.error }, payout.status);
				patch.payoutCountry = payout.country;
			}
			accounts[parsed.providerId] = parsed.account;
		}
		patch.paymentAccounts = Object.keys(accounts).length > 0 ? accounts : undefined;
		if (!current.stripeAccountId) {
			patch.onboardingStatus = Object.values(accounts).some((a) => a.status === "active")
				? "active"
				: "pending";
		}
	}
	if (input.payoutCountry !== undefined && patch.payoutCountry === undefined) {
		// Set on its own, for a vendor onboarded before it was recorded. The
		// provider is asked when an account is attached.
		if (current.stripeAccountId) {
			return json(
				{
					error:
						"This vendor's payout country comes from their Stripe account. Refresh the vendor to fill it in.",
				},
				400,
			);
		}
		const payout = await checkPayoutCountry(ctx, null, null, current, input.payoutCountry);
		if (!payout.ok) return json({ error: payout.error }, payout.status);
		patch.payoutCountry = payout.country;
	}
	if (Object.keys(patch).length === 0) {
		return json({ error: "No updatable fields provided" }, 400);
	}
	const next: Vendor = {
		...current,
		...patch,
		updatedAt: new Date().toISOString(),
	};
	await store.put(vendorId, next);
	return json({ vendor: { ...next, id: vendorId } });
}

interface PaymentAccountInput {
	providerId?: string;
	accountReference?: string | null;
	status?: string;
	currency?: string;
	label?: string;
}

type ParsedPaymentAccount =
	| { ok: true; providerId: string; account: VendorPaymentAccount | null }
	| { ok: false; error: string };

/**
 * Validate a vendor payment account from the admin API. `accountReference:
 * null` (or an empty string) removes the provider's account; anything else
 * must name a registered provider that declares `capabilities.splits`.
 */
function parsePaymentAccount(input: PaymentAccountInput): ParsedPaymentAccount {
	const providerId = typeof input.providerId === "string" ? input.providerId.trim() : "";
	if (!providerId) return { ok: false, error: "paymentAccount.providerId is required" };
	const provider = getPaymentProvider(providerId);
	if (!provider) return { ok: false, error: `Unknown payment provider "${providerId}"` };
	if (!provider.capabilities?.splits) {
		return { ok: false, error: `Payment provider "${providerId}" does not support split payments` };
	}

	const rawReference = input.accountReference;
	if (rawReference === null || (typeof rawReference === "string" && rawReference.trim() === "")) {
		return { ok: true, providerId, account: null };
	}
	if (typeof rawReference !== "string") {
		return { ok: false, error: "paymentAccount.accountReference must be a string or null" };
	}
	const accountReference = rawReference.trim();
	if (!/^\S{4,128}$/u.test(accountReference)) {
		return {
			ok: false,
			error: "paymentAccount.accountReference must be 4–128 characters with no spaces",
		};
	}

	const status = input.status ?? "active";
	if (status !== "active" && status !== "pending" && status !== "disabled") {
		return { ok: false, error: "paymentAccount.status must be active, pending or disabled" };
	}

	const currencyRaw = input.currency?.trim().toUpperCase();
	if (currencyRaw && !/^[A-Z]{3}$/u.test(currencyRaw)) {
		return { ok: false, error: "paymentAccount.currency must be an ISO 4217 code" };
	}

	const label = input.label?.trim();
	if (label && label.length > 80) {
		return { ok: false, error: "paymentAccount.label must be at most 80 characters" };
	}

	return {
		ok: true,
		providerId,
		account: {
			accountReference,
			status,
			...(currencyRaw ? { currency: currencyRaw } : {}),
			...(label ? { label } : {}),
			updatedAt: new Date().toISOString(),
		},
	};
}

async function createVendor(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const input = (routeCtx.input ?? {}) as {
		name?: string;
		email?: string;
		platformFeePercent?: number;
		paymentAccount?: PaymentAccountInput;
		payoutCountry?: string;
	};
	const name = typeof input.name === "string" ? input.name.trim() : "";
	if (!name) return json({ error: "name is required" }, 400);
	const email = typeof input.email === "string" ? input.email.trim() : "";
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
		return json({ error: "A valid email is required" }, 400);
	}
	const fee = input.platformFeePercent ?? 0;
	if (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0 || fee > 100) {
		return json({ error: "platformFeePercent must be between 0 and 100" }, 400);
	}

	const accounts: Record<string, VendorPaymentAccount> = {};
	let payoutCountry: string | undefined;
	if (input.paymentAccount) {
		const parsed = parsePaymentAccount(input.paymentAccount);
		if (!parsed.ok) return json({ error: parsed.error }, 400);
		if (parsed.account) {
			const payout = await checkManualPayoutCountry(
				ctx,
				parsed.providerId,
				null,
				input.payoutCountry,
			);
			if (!payout.ok) return json({ error: payout.error }, payout.status);
			payoutCountry = payout.country;
			accounts[parsed.providerId] = parsed.account;
		}
	}

	const vendor = await createVendorRecord(ctx, {
		name,
		email,
		payoutCountry,
		platformFeePercent: fee,
		paymentAccounts: accounts,
	});
	return json({ vendor }, 201);
}

/** Settle a vendor's payout country with `providerId`, asking the provider when it is configured. */
async function checkManualPayoutCountry(
	ctx: PluginContext,
	providerId: string,
	vendor: Vendor | null,
	requested: unknown,
) {
	const provider = getPaymentProvider(providerId);
	if (!provider) {
		return { ok: false as const, status: 400, error: `Unknown payment provider "${providerId}"` };
	}
	const credentials = await loadPaymentProviderCredentials(ctx.kv, providerId);
	return checkPayoutCountry(ctx, provider, credentials, vendor, requested);
}

function maskAccountNumber(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length <= 4) return "••••";
	return `••••${trimmed.slice(-4)}`;
}

async function listProviderPayoutBanks(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const providerId = (url.searchParams.get("provider") ?? "").trim();
	const country = (url.searchParams.get("country") ?? "").trim().toUpperCase();
	if (!providerId) return json({ error: "provider is required" }, 400);
	if (!/^[A-Z]{2}$/u.test(country)) {
		return json({ error: "country must be an ISO-2 code" }, 400);
	}
	const provider = getPaymentProvider(providerId);
	if (!provider?.listPayoutBanks) {
		return json({ error: `Payment provider "${providerId}" does not support payout banks` }, 400);
	}
	const credentials = await loadPaymentProviderCredentials(ctx.kv, providerId);
	if (!credentials) {
		return json({ error: `Payment provider "${providerId}" is not configured` }, 400);
	}
	try {
		const banks = await provider.listPayoutBanks(ctx, country, credentials);
		return json({ banks });
	} catch (err) {
		return json({ error: err instanceof Error ? err.message : "Could not load banks" }, 502);
	}
}

async function resolveProviderPayoutAccount(
	ctx: PluginContext,
	routeCtx: RouteContext,
): Promise<Response> {
	const input = (routeCtx.input ?? {}) as {
		providerId?: string;
		accountNumber?: string;
		bankCode?: string;
	};
	const providerId = typeof input.providerId === "string" ? input.providerId.trim() : "";
	const accountNumber = typeof input.accountNumber === "string" ? input.accountNumber.trim() : "";
	const bankCode = typeof input.bankCode === "string" ? input.bankCode.trim() : "";
	if (!providerId) return json({ error: "providerId is required" }, 400);
	if (!/^\S{4,34}$/u.test(accountNumber)) {
		return json({ error: "accountNumber must be 4–34 characters with no spaces" }, 400);
	}
	if (!/^\S{1,16}$/u.test(bankCode)) {
		return json({ error: "bankCode is required" }, 400);
	}
	const provider = getPaymentProvider(providerId);
	if (!provider?.resolvePayoutAccount) {
		return json(
			{ error: `Payment provider "${providerId}" does not support account resolution` },
			400,
		);
	}
	const credentials = await loadPaymentProviderCredentials(ctx.kv, providerId);
	if (!credentials) {
		return json({ error: `Payment provider "${providerId}" is not configured` }, 400);
	}
	try {
		const result = await provider.resolvePayoutAccount(
			ctx,
			{ accountNumber, bankCode },
			credentials,
		);
		if (!result.accountName?.trim()) {
			return json({ error: "Provider returned no account name" }, 502);
		}
		return json({ accountName: result.accountName.trim() });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : "Could not resolve the account" },
			502,
		);
	}
}

async function createProviderPayoutAccount(
	ctx: PluginContext,
	routeCtx: RouteContext,
): Promise<Response> {
	const input = (routeCtx.input ?? {}) as {
		providerId?: string;
		vendorId?: string;
		accountNumber?: string;
		bankCode?: string;
		country?: string;
		businessName?: string;
		businessEmail?: string;
		businessMobile?: string;
		businessContact?: string;
		businessContactMobile?: string;
		splitType?: string;
		splitValue?: number;
		metadata?: Record<string, string>;
		replace?: boolean;
	};
	const providerId = typeof input.providerId === "string" ? input.providerId.trim() : "";
	const vendorId = typeof input.vendorId === "string" ? input.vendorId.trim() : "";
	const accountNumber = typeof input.accountNumber === "string" ? input.accountNumber.trim() : "";
	const bankCode = typeof input.bankCode === "string" ? input.bankCode.trim() : "";
	const country = (typeof input.country === "string" ? input.country : "").trim().toUpperCase();
	const businessName = typeof input.businessName === "string" ? input.businessName.trim() : "";
	const businessEmail = typeof input.businessEmail === "string" ? input.businessEmail.trim() : "";
	const businessMobile =
		typeof input.businessMobile === "string" ? input.businessMobile.trim() : "";

	if (!providerId || !vendorId) {
		return json({ error: "providerId and vendorId are required" }, 400);
	}
	if (!/^\S{4,34}$/u.test(accountNumber)) {
		return json({ error: "accountNumber must be 4–34 characters with no spaces" }, 400);
	}
	if (!/^\S{1,16}$/u.test(bankCode)) return json({ error: "bankCode is required" }, 400);
	if (!/^[A-Z]{2}$/u.test(country)) {
		return json({ error: "country must be an ISO-2 code" }, 400);
	}
	if (!businessName) return json({ error: "businessName is required" }, 400);
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(businessEmail)) {
		return json({ error: "A valid businessEmail is required" }, 400);
	}
	if (!businessMobile) return json({ error: "businessMobile is required" }, 400);

	const splitType = input.splitType ?? "percentage";
	if (splitType !== "percentage" && splitType !== "flat") {
		return json({ error: "splitType must be percentage or flat" }, 400);
	}
	const splitValue = input.splitValue ?? (splitType === "percentage" ? 0.1 : 0);
	if (typeof splitValue !== "number" || !Number.isFinite(splitValue) || splitValue < 0) {
		return json({ error: "splitValue must be a non-negative number" }, 400);
	}
	if (splitType === "percentage" && splitValue > 1) {
		return json({ error: "percentage splitValue is a decimal from 0 to 1" }, 400);
	}
	if (splitType === "flat" && splitValue <= 0) {
		return json({ error: "flat splitValue must be positive" }, 400);
	}

	const provider = getPaymentProvider(providerId);
	if (!provider?.createPayoutAccount) {
		return json(
			{ error: `Payment provider "${providerId}" does not support payout onboarding` },
			400,
		);
	}
	const lookupCountries = payoutVerificationCountries(provider);
	const canVerify =
		typeof provider.resolvePayoutAccount === "function" &&
		(lookupCountries === null || lookupCountries.includes(country.toUpperCase()));
	const credentials = await loadPaymentProviderCredentials(ctx.kv, providerId);
	if (!credentials) {
		return json({ error: `Payment provider "${providerId}" is not configured` }, 400);
	}

	const store = storeOf<Vendor>(ctx, "vendors");
	const vendor = (await store.get(vendorId)) as Vendor | null;
	if (!vendor) return json({ error: "Vendor not found" }, 404);
	if (vendor.paymentAccounts?.[providerId] && input.replace !== true) {
		return json(
			{
				error: `Vendor already has a ${providerId} payout account. Remove it or pass replace: true.`,
			},
			409,
		);
	}

	const payout = await checkPayoutCountry(ctx, provider, credentials, vendor, country);
	if (!payout.ok) return json({ error: payout.error }, payout.status);

	try {
		const created = await provider.createPayoutAccount(
			ctx,
			{
				accountNumber,
				bankCode,
				country,
				businessName,
				businessEmail,
				businessMobile,
				...(typeof input.businessContact === "string" && input.businessContact.trim()
					? { businessContact: input.businessContact.trim() }
					: {}),
				...(typeof input.businessContactMobile === "string" && input.businessContactMobile.trim()
					? { businessContactMobile: input.businessContactMobile.trim() }
					: {}),
				splitType,
				splitValue,
				...(input.metadata ? { metadata: input.metadata } : {}),
			},
			credentials,
		);
		if (!created.accountReference?.trim()) {
			return json({ error: "Provider returned no account reference" }, 502);
		}
		if (canVerify && !created.accountName?.trim()) {
			return json({ error: "Provider returned no account name" }, 502);
		}
		const now = new Date().toISOString();
		const account: VendorPaymentAccount = {
			accountReference: created.accountReference.trim(),
			status: "active",
			...(created.accountName ? { accountName: created.accountName.trim() } : {}),
			verified: created.verified ?? canVerify,
			...(created.bankName ? { bankName: created.bankName } : {}),
			bankCode: created.bankCode ?? bankCode,
			country: created.country ?? country,
			maskedAccountNumber: created.maskedAccountNumber ?? maskAccountNumber(accountNumber),
			...(created.metadata ? { metadata: created.metadata } : {}),
			...(created.bankName ? { label: created.bankName } : {}),
			createdAt: now,
			updatedAt: now,
		};
		const accounts = { ...(vendor.paymentAccounts ?? {}), [providerId]: account };
		const next: Vendor = {
			...vendor,
			payoutCountry: payout.country,
			paymentAccounts: accounts,
			...(vendor.stripeAccountId ? {} : { onboardingStatus: "active" }),
			updatedAt: now,
		};
		await store.put(vendorId, next);
		return json({ vendor: { ...next, id: vendorId } }, 201);
	} catch (err) {
		return json(
			{
				error: err instanceof Error ? err.message : "Could not create the payout account",
			},
			502,
		);
	}
}

async function refreshVendorFromStripe(ctx: PluginContext, vendorId: string): Promise<Response> {
	const client = await loadStripeClient(ctx);
	if (!client) return json({ error: "Stripe not configured" }, 500);
	const store = storeOf<Vendor>(ctx, "vendors");
	const current = (await store.get(vendorId)) as Vendor | null;
	if (!current) return json({ error: "Vendor not found" }, 404);
	if (!current.stripeAccountId) {
		return json({ error: "Vendor has no Stripe account" }, 400);
	}
	try {
		const account = await stripeCall<{
			id: string;
			details_submitted?: boolean;
			charges_enabled?: boolean;
			payouts_enabled?: boolean;
			country?: string;
		}>(ctx, {
			method: "GET",
			path: `/accounts/${current.stripeAccountId}`,
			client,
		});
		const onboardingStatus: Vendor["onboardingStatus"] = account.charges_enabled
			? "active"
			: account.details_submitted
				? "restricted"
				: "pending";
		const payoutCountry = account.country?.toUpperCase() ?? current.payoutCountry;
		const next: Vendor = {
			...current,
			...(payoutCountry ? { payoutCountry } : {}),
			detailsSubmitted: !!account.details_submitted,
			chargesEnabled: !!account.charges_enabled,
			payoutsEnabled: !!account.payouts_enabled,
			onboardingStatus,
			updatedAt: new Date().toISOString(),
		};
		await store.put(vendorId, next);
		return json({ vendor: { ...next, id: vendorId } });
	} catch (err) {
		return json({ error: err instanceof Error ? err.message : "Stripe refresh failed" }, 502);
	}
}

async function postVendorOnboardLink(
	ctx: PluginContext,
	routeCtx: RouteContext,
): Promise<Response> {
	const client = await loadStripeClient(ctx);
	if (!client) return json({ error: "Stripe not configured" }, 500);
	const body = (routeCtx.input ?? {}) as {
		vendorId?: string;
		email?: string;
		name?: string;
		country?: string;
		platformFeePercent?: number;
		refreshUrl?: string;
		returnUrl?: string;
	};
	if (!body.email || !body.name || !body.refreshUrl || !body.returnUrl) {
		return json({ error: "email, name, refreshUrl, returnUrl are required" }, 400);
	}
	// A vendor with a Stripe account is only being sent a fresh link. Anyone
	// else is about to get an account, which is created in one country for good.
	const existing = body.vendorId
		? await getVendor(ctx, body.vendorId)
		: await findVendorByEmail(ctx, body.email.toLowerCase());
	let country: string | undefined;
	if (!existing?.stripeAccountId) {
		const payout = await checkManualPayoutCountry(ctx, "stripe", existing, body.country);
		if (!payout.ok) return json({ error: payout.error }, payout.status);
		country = payout.country;
	}
	const result = await startOnboarding(ctx, {
		...(body.vendorId ? { vendorId: body.vendorId } : {}),
		email: body.email,
		name: body.name,
		...(country ? { country } : {}),
		...(body.platformFeePercent !== undefined
			? { platformFeePercent: body.platformFeePercent }
			: {}),
		refreshUrl: body.refreshUrl,
		returnUrl: body.returnUrl,
		client,
	});
	return json(result);
}

/**
 * Send a vendor a new settings link. The new nonce ends every link sent
 * before, so this is also how the operator cuts an old link off.
 */
async function postVendorSettingsLink(
	ctx: PluginContext,
	routeCtx: RouteContext,
): Promise<Response> {
	const { vendorId } = (routeCtx.input ?? {}) as { vendorId?: unknown };
	if (typeof vendorId !== "string" || !vendorId) {
		return json({ error: "vendorId is required" }, 400);
	}
	const sent = await sendSettingsLink(ctx, vendorId);
	if (!sent) return json({ error: "Vendor not found" }, 404);
	const { url, expiresAt, emailed } = sent;
	return json({ url, expiresAt: new Date(expiresAt).toISOString(), emailed });
}

async function getVendorPayouts(
	ctx: PluginContext,
	vendorId: string,
	req: Request,
): Promise<Response> {
	const url = new URL(req.url);
	const sync = url.searchParams.get("sync") === "1";
	if (sync) {
		const client = await loadStripeClient(ctx);
		if (!client) return json({ error: "Stripe not configured" }, 500);
		await syncPayoutsFromStripe(ctx, { vendorId, client });
	}
	const result = await storeOf<VendorPayout>(ctx, "vendor_payouts").query({
		where: { vendorId },
		orderBy: { createdAt: "desc" },
		limit: 100,
	});
	return json({
		items: result.items.map((r) => ({ ...(r.data as VendorPayout), id: r.id })),
	});
}

// ────────────────────────────────────────────────────────────────────────────
// Reports
// ────────────────────────────────────────────────────────────────────────────

// A plain `YYYY-MM-DD` parses to 00:00:00Z which, when used as an upper
// bound, excludes all orders placed *on* that day. Callers expect an
// inclusive range, so bump date-only `to` values to the end of the day.
function parseToMs(value: string | null): number {
	if (!value) return Date.parse(new Date().toISOString());
	return /^\d{4}-\d{2}-\d{2}$/.test(value)
		? Date.parse(`${value}T23:59:59.999Z`)
		: Date.parse(value);
}

/**
 * Every row a query matches: storage returns at most 100 of them at a time, whatever `limit` asks
 * for. Only one page is held at a time, so add rows up as they come instead of collecting them.
 */
async function* everyRow<T>(
	store: StorageCollection<T>,
	query: Parameters<StorageCollection<T>["query"]>[0] = {},
): AsyncGenerator<{ id: string; data: T }> {
	let cursor: string | undefined;
	do {
		const page = await store.query({ ...query, limit: 100, cursor });
		yield* page.items;
		cursor = page.hasMore ? (page.cursor ?? undefined) : undefined;
	} while (cursor);
}

async function reportRevenue(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const fromMs = Date.parse(url.searchParams.get("from") ?? "1970-01-01T00:00:00Z");
	const toMs = parseToMs(url.searchParams.get("to"));
	const groupBy = url.searchParams.get("groupBy") ?? "day";

	const rows = everyRow(storeOf<Order>(ctx, "orders"), { where: { paymentStatus: "paid" } });
	const byBucket = new Map<string, Map<string, number>>();
	for await (const { data: o } of rows) {
		const ts = Date.parse(o.createdAt);
		if (ts < fromMs || ts > toMs) continue;
		const bucket = bucketFor(o.createdAt, groupBy);
		const inner = byBucket.get(bucket) ?? new Map();
		inner.set(o.currency, (inner.get(o.currency) ?? 0) + o.paidTotal.amount);
		byBucket.set(bucket, inner);
	}
	const series = [...byBucket.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([bucket, currencies]) => ({
			bucket,
			currencies: Object.fromEntries(currencies),
		}));
	return json({ groupBy, series });
}

function bucketFor(iso: string, groupBy: string): string {
	if (groupBy === "month") return iso.slice(0, 7);
	if (groupBy === "week") {
		// ISO week bucket via Thursday anchor.
		const d = new Date(iso);
		const day = d.getUTCDay() || 7;
		d.setUTCDate(d.getUTCDate() + 4 - day);
		const year = d.getUTCFullYear();
		const weekNum = Math.ceil(((d.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
		return `${year}-W${String(weekNum).padStart(2, "0")}`;
	}
	return iso.slice(0, 10);
}

async function reportTopProducts(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const limit = Math.min(50, Number.parseInt(url.searchParams.get("limit") ?? "10", 10));
	const fromMs = Date.parse(url.searchParams.get("from") ?? "1970-01-01T00:00:00Z");
	const toMs = parseToMs(url.searchParams.get("to"));

	// Filter orders by date first so we only sum line items from orders in
	// the requested range.
	const inRangeOrderIds = new Set<string>();
	for await (const row of everyRow(storeOf<Order>(ctx, "orders"))) {
		const o = row.data;
		const ts = Date.parse(o.createdAt);
		if (ts >= fromMs && ts <= toMs) inRangeOrderIds.add(row.id);
	}

	const counts = new Map<
		string,
		{ productId: string; name: string; units: number; revenue: number; currency: string }
	>();
	for await (const { data: it } of everyRow(storeOf<OrderItem>(ctx, "order_items"))) {
		if (!inRangeOrderIds.has(it.orderId)) continue;
		const key = it.productId;
		const prev = counts.get(key) ?? {
			productId: key,
			name: it.name,
			units: 0,
			revenue: 0,
			currency: it.total.currency,
		};
		prev.units += it.quantity;
		prev.revenue += it.total.amount;
		counts.set(key, prev);
	}
	const items = [...counts.values()].sort((a, b) => b.revenue - a.revenue).slice(0, limit);
	return json({ items });
}

async function reportTopCustomers(ctx: PluginContext, req: Request): Promise<Response> {
	const url = new URL(req.url);
	const limit = Math.max(0, Math.min(50, Number.parseInt(url.searchParams.get("limit") ?? "10", 10)));
	const spent = (customer: Customer) =>
		Object.values(customer.totalSpent ?? {}).reduce((sum, value) => sum + value, 0);
	let items: Customer[] = [];
	for await (const row of everyRow(storeOf<Customer>(ctx, "customers"))) {
		items.push({ ...row.data, id: row.id });
		if (items.length < limit + 100) continue;
		items = items.sort((a, b) => spent(b) - spent(a)).slice(0, limit);
	}
	items = items.sort((a, b) => spent(b) - spent(a)).slice(0, limit);
	return json({ items });
}

async function reportMrr(ctx: PluginContext): Promise<Response> {
	const rows = everyRow(storeOf<Subscription>(ctx, "subscriptions"), {
		where: { status: "active" },
	});
	const mrr: Record<string, number> = {};
	for await (const { data: sub } of rows) {
		const months =
			sub.interval === "month"
				? sub.intervalCount
				: sub.interval === "year"
					? sub.intervalCount * 12
					: sub.interval === "week"
						? sub.intervalCount / 4.345
						: sub.intervalCount / 30;
		if (months <= 0) continue;
		const perMonth = Math.round((sub.unitAmount.amount * sub.quantity) / months);
		mrr[sub.currency] = (mrr[sub.currency] ?? 0) + perMonth;
	}
	return json({ mrr });
}

// ────────────────────────────────────────────────────────────────────────────
// Widgets
// ────────────────────────────────────────────────────────────────────────────

async function widgetRevenue(ctx: PluginContext): Promise<Response> {
	const now = Date.now();
	const sevenAgo = new Date(now - 7 * 86_400_000).toISOString();
	const thirtyAgo = new Date(now - 30 * 86_400_000).toISOString();
	const range = { gte: thirtyAgo, lte: new Date(now).toISOString() };
	const orders = storeOf<Order>(ctx, "orders");
	const paymentStatus = { in: ["paid", "partially-refunded", "refunded"] };
	const seven: Record<string, number> = Object.create(null);
	const thirty: Record<string, number> = Object.create(null);

	const dateQueries: NonNullable<Parameters<typeof orders.query>[0]>[] = [
		{ where: { paidAt: range, paymentStatus } },
		{ where: { paidAt: null, createdAt: range, paymentStatus } },
	];
	for (const query of dateQueries) {
		let cursor: string | undefined;
		do {
			const page = await orders.query({ ...query, limit: 100, cursor });
			for (const { data: order } of page.items) {
				const net = Math.max(0, order.paidTotal.amount - (order.refundedTotal?.amount ?? 0));
				thirty[order.currency] = (thirty[order.currency] ?? 0) + net;
				if ((order.paidAt ?? order.createdAt) >= sevenAgo) {
					seven[order.currency] = (seven[order.currency] ?? 0) + net;
				}
			}
			cursor = page.hasMore ? (page.cursor ?? undefined) : undefined;
		} while (cursor);
	}

	return json({ sevenDay: seven, thirtyDay: thirty });
}

async function widgetLowStock(ctx: PluginContext): Promise<Response> {
	// Scan at most 200 products; for larger catalogues we'd need an index.
	if (!ctx.content) return json({ items: [] });
	const result = await ctx.content.list("products", { limit: 200 });
	for (const it of result.items) {
		const data = normalizeProductFields(it.data as Record<string, unknown>);
		if (!isTrackedProduct(data) || data.stockQuantity === null) continue;
		const stamp = recordStamp(it);
		await observePublishedQuantity(ctx, it.id, {
			contentQuantity: data.stockQuantity,
			...(stamp ? { baselineAt: stamp } : {}),
		});
	}
	const ids = result.items.map((it) => stockLevelId(it.id));
	const rows = await getStockLevels(ctx, ids);
	const items = result.items
		.map((it) => {
			const data = normalizeProductFields(it.data as Record<string, unknown>);
			if (!isTrackedProduct(data)) return null;
			const row = rows.get(stockLevelId(it.id));
			const live = availableOnHand(data.stockQuantity, row);
			const belowThresholdAt = row?.belowThresholdAt ?? data.belowThresholdAt ?? null;
			const threshold = data.lowStockThreshold;
			const low =
				(threshold != null && live != null && live < threshold) || belowThresholdAt != null;
			if (!low) return null;
			return {
				productId: it.id,
				title: data.title,
				stockQuantity: live,
				lowStockThreshold: threshold,
				belowThresholdAt,
			};
		})
		.filter((p): p is NonNullable<typeof p> => p != null)
		.slice(0, 10);
	return json({ items });
}

async function widgetRecentOrders(ctx: PluginContext): Promise<Response> {
	const result = await storeOf<Order>(ctx, "orders").query({
		orderBy: { createdAt: "desc" },
		limit: 5,
	});
	return json({
		items: result.items.map((r) => {
			const o = r.data as Order;
			return {
				id: r.id,
				orderNumber: o.orderNumber,
				status: o.status,
				total: o.total,
				customerEmail: o.customerEmail,
				createdAt: o.createdAt,
			};
		}),
	});
}

async function widgetPendingReviews(ctx: PluginContext): Promise<Response> {
	const count = await storeOf<Review>(ctx, "reviews").count({ status: "pending" });
	return json({ count });
}

async function widgetFailedSubscriptions(ctx: PluginContext): Promise<Response> {
	const subscriptions = storeOf<Subscription>(ctx, "subscriptions");
	const where = { status: "past_due" };
	const [count, result] = await Promise.all([
		subscriptions.count(where),
		subscriptions.query({ where, limit: 5 }),
	]);
	// The provider's token stays on the server.
	return json({
		count,
		items: result.items.map(({ data: { providerSubscriptionToken: _token, ...row }, id }) => ({
			...row,
			id,
		})),
	});
}

/**
 * Set live on-hand for a tracked product or variant.
 *
 * Writes the `stock_levels` row and an `admin_adjustment` ledger entry.
 * Publishing the same `stock_quantity` again is a no-op in EmDash, so
 * this is how a merchant restocks back to the published baseline
 * (sold 3 of 10, restock to 10).
 */
async function postSetStock(ctx: PluginContext, routeCtx: RouteContext): Promise<Response> {
	const body = (routeCtx.input ?? {}) as {
		productId?: string;
		variantId?: string;
		quantity?: number;
	};
	if (!body.productId) return json({ error: "productId required" }, 400);
	if (typeof body.quantity !== "number" || !Number.isInteger(body.quantity) || body.quantity < 0) {
		return json({ error: "quantity must be a non-negative integer" }, 400);
	}

	const tracked = await loadTrackedBaseline(ctx, body.productId, body.variantId);
	if (!tracked) {
		return json({ error: "Product or variant is not tracking stock" }, 400);
	}

	try {
		const result = await setLiveOnHand(ctx, {
			productId: body.productId,
			...(body.variantId ? { variantId: body.variantId } : {}),
			baseline: tracked.baseline,
			...(tracked.baselineAt ? { baselineAt: tracked.baselineAt } : {}),
			onHand: body.quantity,
			...(tracked.lowStockThreshold !== undefined
				? { lowStockThreshold: tracked.lowStockThreshold }
				: {}),
			...(tracked.previousBelowThresholdAt !== undefined
				? { previousBelowThresholdAt: tracked.previousBelowThresholdAt }
				: {}),
		});
		if (result.delta !== 0) {
			await putLedgerEntry(ctx, {
				productId: body.productId,
				...(body.variantId ? { variantId: body.variantId } : {}),
				delta: result.delta,
				newStockLevel: result.onHand,
				reason: "admin_adjustment",
				...(routeCtx.user?.id ? { userId: routeCtx.user.id } : {}),
			});
		}
		return json({
			productId: body.productId,
			...(body.variantId ? { variantId: body.variantId } : {}),
			onHand: result.onHand,
			previousOnHand: result.previousOnHand,
			delta: result.delta,
		});
	} catch (err) {
		return json({ error: err instanceof Error ? err.message : "Could not set stock" }, 400);
	}
}

// ────────────────────────────────────────────────────────────────────────────
// Route map
// ────────────────────────────────────────────────────────────────────────────

export const adminApiRoutes = {
	...adminVariantRoutes,

	"admin/subscription-invoice/refunds": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const invoiceId = new URL(routeCtx.request.url).searchParams.get("invoiceId");
			if (!invoiceId) return json({ error: "Missing invoice id" }, 400);
			const result = await listSubscriptionInvoiceRefunds(getCtx(routeCtx, _c), invoiceId);
			return result ? json(result) : json({ error: "Invoice not found" }, 404);
		},
	},
	// Orders
	"admin/orders": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			queryOrders(getCtx(routeCtx, _c), routeCtx.request),
	},
	"admin/orders/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "orders");
			if (!id) return json({ error: "Missing order id" }, 400);
			return getOrderDetail(ctx, id, isAdmin(routeCtx));
		},
	},
	"admin/orders/refund": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can issue refunds.");
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "orders");
			if (!id) return json({ error: "Missing order id" }, 400);
			return postOrderRefund(ctx, id, routeCtx);
		},
	},
	"admin/orders/refund-hold/discard": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can discard a refund hold.");
			if (routeCtx.request.method !== "POST") return json({ error: "Method not allowed" }, 405);
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "orders");
			if (!id) return json({ error: "Missing order id" }, 400);
			return discardRefundHold(ctx, id, routeCtx);
		},
	},
	"admin/orders/status": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "orders");
			if (!id) return json({ error: "Missing order id" }, 400);
			return postOrderStatus(ctx, id, routeCtx);
		},
	},
	"admin/stock/set": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			postSetStock(getCtx(routeCtx, _c), routeCtx),
	},

	// Customers
	"admin/customers": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			queryCustomers(getCtx(routeCtx, _c), routeCtx.request),
	},
	"admin/customers/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const id = queryOrPath(routeCtx.request, "id", "customers");
			if (!id) return json({ error: "Missing customer id" }, 400);
			return getCustomerDetail(getCtx(routeCtx, _c), id);
		},
	},

	// Coupons
	"admin/coupons": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (routeCtx.request.method === "POST") {
				const body = (routeCtx.input ?? {}) as Partial<Coupon> & { code?: string };
				const problem = couponInputError(body);
				if (problem) return json({ error: problem }, 400);
				const refusal = await couponOwnerRefusal(ctx, routeCtx, null);
				if (refusal) return refusal;
				const coupon = await upsertCoupon(ctx, body as Partial<Coupon> & { code: string });
				return json({ coupon });
			}
			return listCoupons(ctx, routeCtx.request);
		},
	},
	"admin/coupons/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "coupons");
			if (!id) return json({ error: "Missing coupon id" }, 400);
			const refusal = await couponOwnerRefusal(
				ctx,
				routeCtx,
				await storeOf<Coupon>(ctx, "coupons").get(id),
			);
			if (refusal) return refusal;
			if (routeCtx.request.method === "DELETE") {
				await storeOf<Coupon>(ctx, "coupons").delete(id);
				return json({ ok: true });
			}
			const body = routeCtx.input as Partial<Coupon>;
			const coupon = await upsertCoupon(
				ctx,
				{ ...body, code: body.code ?? "" } as Partial<Coupon> & { code: string },
				id,
			);
			return json({ coupon });
		},
	},

	// Shipping
	"admin/shipping": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			listShippingZones(getCtx(routeCtx, _c)),
	},
	"admin/shipping/zones": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (routeCtx.request.method === "POST") return postShippingZone(ctx, routeCtx);
			return listShippingZones(ctx);
		},
	},
	"admin/shipping/zones/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "zones");
			if (!id) return json({ error: "Missing zone id" }, 400);
			if (routeCtx.request.method === "PATCH") return patchShippingZone(ctx, id, routeCtx);
			if (routeCtx.request.method === "DELETE") return deleteShippingZone(ctx, id);
			return json({ error: "Method not allowed" }, 405);
		},
	},
	"admin/shipping/check": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (routeCtx.request.method !== "POST") return json({ error: "Method not allowed" }, 405);
			return checkShippingAddress(getCtx(routeCtx, _c), routeCtx);
		},
	},
	"admin/shipping/methods": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (routeCtx.request.method === "POST") return postShippingMethod(ctx, routeCtx);
			return json({ error: "Method not allowed" }, 405);
		},
	},
	"admin/shipping/methods/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "methods");
			if (!id) return json({ error: "Missing method id" }, 400);
			if (routeCtx.request.method === "PATCH") return patchShippingMethod(ctx, id, routeCtx);
			if (routeCtx.request.method === "DELETE") return deleteShippingMethod(ctx, id);
			return json({ error: "Method not allowed" }, 405);
		},
	},
	"admin/shipping/classes": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (routeCtx.request.method === "POST") return postShippingClass(ctx, routeCtx);
			return json({ error: "Method not allowed" }, 405);
		},
	},
	"admin/shipping/classes/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "classes");
			if (!id) return json({ error: "Missing class id" }, 400);
			if (routeCtx.request.method === "PATCH") return patchShippingClass(ctx, id, routeCtx);
			if (routeCtx.request.method === "DELETE") return deleteShippingClass(ctx, id);
			return json({ error: "Method not allowed" }, 405);
		},
	},

	// Tax
	"admin/tax/rates": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (routeCtx.request.method === "POST") return postTaxRate(ctx, routeCtx);
			return listTaxRates(ctx);
		},
	},
	"admin/tax/rates/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const id = queryOrPath(routeCtx.request, "id", "rates");
			if (!id) return json({ error: "Missing rate id" }, 400);
			if (routeCtx.request.method === "PATCH") return patchTaxRate(ctx, id, routeCtx);
			if (routeCtx.request.method === "DELETE") return deleteTaxRate(ctx, id);
			return json({ error: "Method not allowed" }, 405);
		},
	},

	// Subscriptions
	"admin/subscriptions": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			listSubscriptions(getCtx(routeCtx, _c), routeCtx.request),
	},
	"admin/subscriptions/action": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can change a subscription.");
			const url = new URL(routeCtx.request.url);
			const input = (routeCtx.input ?? {}) as {
				id?: string;
				action?: string;
			};
			// Prefer query/body; fall back to legacy path segments.
			const parts = pathParts(routeCtx.request);
			const subIdx = parts.lastIndexOf("subscriptions");
			const id =
				url.searchParams.get("id") ?? input.id ?? (subIdx !== -1 ? parts[subIdx + 1] : undefined);
			const action =
				url.searchParams.get("action") ??
				input.action ??
				(subIdx !== -1 ? parts[subIdx + 2] : undefined);
			if (!id || !action) {
				return json({ error: "Missing subscription id or action" }, 400);
			}
			return postSubscriptionAction(ctx, id, action, routeCtx);
		},
	},

	// Reviews
	"admin/reviews": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			listReviews(getCtx(routeCtx, _c), routeCtx.request),
	},
	"admin/reviews/moderate": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const id = queryOrPath(routeCtx.request, "id", "reviews");
			if (!id) return json({ error: "Missing review id" }, 400);
			return postReviewModerate(getCtx(routeCtx, _c), id, routeCtx);
		},
	},

	// Vendors
	"admin/vendors": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			return listVendors(ctx, routeCtx.request);
		},
	},
	"admin/vendors/onboard-link": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can manage vendor payouts.");
			if (!(await requireConnectEnabled(ctx))) return connectOffResponse();
			return postVendorOnboardLink(ctx, routeCtx);
		},
	},
	"admin/vendors/settings-link": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!isAdmin(routeCtx)) {
				return adminOnly("Only an admin can send a vendor their settings link.");
			}
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			if (routeCtx.request.method !== "POST") {
				return json({ error: "Method not allowed" }, 405);
			}
			return postVendorSettingsLink(ctx, routeCtx);
		},
	},
	"admin/vendors/item": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			const writes = routeCtx.request.method === "POST" || routeCtx.request.method === "PATCH";
			if (writes && !isAdmin(routeCtx)) {
				return adminOnly("Only an admin can manage vendor payouts.");
			}
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			if (routeCtx.request.method === "POST") {
				return createVendor(ctx, routeCtx);
			}
			const id = queryOrPath(routeCtx.request, "id", "vendors");
			if (!id) return json({ error: "Missing vendor id" }, 400);
			if (routeCtx.request.method === "PATCH") {
				return patchVendor(ctx, id, routeCtx);
			}
			return json({ error: "Method not allowed" }, 405);
		},
	},
	"admin/vendors/payout-banks": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			return listProviderPayoutBanks(ctx, routeCtx.request);
		},
	},
	"admin/vendors/payout-account/resolve": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can manage vendor payouts.");
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			if (routeCtx.request.method !== "POST") {
				return json({ error: "Method not allowed" }, 405);
			}
			return resolveProviderPayoutAccount(ctx, routeCtx);
		},
	},
	"admin/vendors/payout-account": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can manage vendor payouts.");
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			if (routeCtx.request.method !== "POST") {
				return json({ error: "Method not allowed" }, 405);
			}
			return createProviderPayoutAccount(ctx, routeCtx);
		},
	},
	"admin/vendors/refresh": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await requireConnectEnabled(ctx))) return connectOffResponse();
			const id = queryOrPath(routeCtx.request, "id", "vendors");
			if (!id) return json({ error: "Missing vendor id" }, 400);
			return refreshVendorFromStripe(ctx, id);
		},
	},
	"admin/vendors/payouts": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await requireConnectEnabled(ctx))) return connectOffResponse();
			const id = queryOrPath(routeCtx.request, "id", "vendors");
			if (!id) return json({ error: "Missing vendor id" }, 400);
			return getVendorPayouts(ctx, id, routeCtx.request);
		},
	},
	"admin/vendor-applications": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			return listVendorApplications(ctx, routeCtx.request);
		},
	},
	"admin/vendor-applications/approve": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can approve a vendor.");
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			if (routeCtx.request.method !== "POST") return json({ error: "Method not allowed" }, 405);
			const result = await approveApplication(ctx, applicationIdOf(routeCtx));
			if (!result.ok) return json({ error: result.error }, result.status);
			const { vendor, url, expiresAt, emailed } = result;
			return json({ vendor, url, expiresAt: new Date(expiresAt).toISOString(), emailed });
		},
	},
	"admin/vendor-applications/decline": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can decline a vendor.");
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			if (routeCtx.request.method !== "POST") return json({ error: "Method not allowed" }, 405);
			const result = await declineApplication(ctx, applicationIdOf(routeCtx));
			return result.ok ? json({ ok: true }) : json({ error: result.error }, result.status);
		},
	},
	"admin/vendor-applications/item": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can delete an application.");
			if (!(await requireVendorRoutesEnabled(ctx))) return vendorRoutesOffResponse();
			if (routeCtx.request.method !== "DELETE") return json({ error: "Method not allowed" }, 405);
			const id = queryOrPath(routeCtx.request, "id", "vendor-applications");
			if (!id || !(await getApplication(ctx, id))) {
				return json({ error: "Application not found" }, 404);
			}
			await applicationsStore(ctx).delete(id);
			return json({ ok: true });
		},
	},

	// Reports
	"admin/reports/revenue": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			reportRevenue(getCtx(routeCtx, _c), routeCtx.request),
	},
	"admin/reports/top-products": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			reportTopProducts(getCtx(routeCtx, _c), routeCtx.request),
	},
	"admin/reports/top-customers": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			reportTopCustomers(getCtx(routeCtx, _c), routeCtx.request),
	},
	"admin/reports/mrr": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => reportMrr(getCtx(routeCtx, _c)),
	},

	// Widgets
	"admin/widgets/revenue-snapshot": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			widgetRevenue(getCtx(routeCtx, _c)),
	},
	"admin/widgets/low-stock-alerts": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			widgetLowStock(getCtx(routeCtx, _c)),
	},
	"admin/widgets/recent-orders": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			widgetRecentOrders(getCtx(routeCtx, _c)),
	},
	"admin/widgets/pending-reviews": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			widgetPendingReviews(getCtx(routeCtx, _c)),
	},
	"admin/widgets/failed-subscriptions": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) =>
			widgetFailedSubscriptions(getCtx(routeCtx, _c)),
	},

	// Settings
	"admin/settings": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			const ctx = getCtx(routeCtx, _c);
			if (routeCtx.request.method === "POST") {
				const body = (routeCtx.input ?? {}) as Record<string, unknown>;
				// Drop masked-secret noops up front so validation sees only
				// real writes.
				for (const k of Object.keys(body)) {
					if (
						isSecretSetting(k) &&
						typeof body[k] === "string" &&
						(body[k] as string).startsWith(MASKED_SECRET_PREFIX)
					) {
						delete body[k];
					}
				}
				if (!isAdmin(routeCtx) && Object.keys(body).some(isPaymentSetting)) {
					return adminOnly("Only an admin can change payment settings.");
				}
				if (
					!isAdmin(routeCtx) &&
					Object.keys(body).some((k) => VENDOR_PAYOUT_SETTINGS_KEYS.has(k))
				) {
					return adminOnly("Only an admin can change vendor payout settings.");
				}
				if (!isAdmin(routeCtx) && Object.keys(body).some((k) => SKIN_SETTINGS_KEYS.has(k))) {
					return adminOnly("Only an admin can change the store's skin settings.");
				}
				if (
					!isAdmin(routeCtx) &&
					Object.keys(body).some((k) => STOREFRONT_TEXT_SETTINGS_KEYS.has(k))
				) {
					return adminOnly("Only an admin can change storefront text.");
				}
				if (!isAdmin(routeCtx) && Object.keys(body).some((k) => EXTENSION_SETTINGS_KEYS.has(k))) {
					return adminOnly("Only an admin can change the extension secret.");
				}
				if (!isAdmin(routeCtx) && Object.keys(body).some((k) => COUNTER_SETTINGS_KEYS.has(k))) {
					return adminOnly("Only an admin can change counter sale settings.");
				}
				const currentEnabled = await ctx.kv.get<string[]>("settings:enabledCurrencies");
				const skinIds =
					typeof body.storefrontSkin === "string" ? await knownSkinIds(ctx) : undefined;
				const report = validateSettings(body, {
					currentEnabledCurrencies: currentEnabled ?? undefined,
					extraSecret: providerCredentialSpec,
					...(skinIds ? { skinExists: (id: string) => skinIds.has(id) } : {}),
				});
				const providerError = unregisteredProviderError(report.values.paymentProvider);
				if (providerError) {
					report.ok = false;
					report.errors.paymentProvider = providerError;
				}
				if (!report.ok) {
					return json({ error: "invalid_settings", errors: report.errors }, 400);
				}
				for (const [k, v] of Object.entries(report.values)) {
					await ctx.kv.set(`settings:${k}`, v);
				}
				return json({ ok: true });
			}
			const values: Record<string, unknown> = {};
			const secrets: Record<string, { isSet: boolean; hint: string | null }> = {};
			for (const key of SETTINGS_KEYS) {
				const v = await ctx.kv.get(`settings:${key}`);
				if (SECRET_SETTINGS_KEYS.has(key)) {
					const isSet = typeof v === "string" && v.length > 0;
					secrets[key] = {
						isSet,
						hint: isSet ? secretHint(v) : null,
					};
					values[key] = null;
				} else {
					values[key] = v ?? null;
				}
			}
			return json({
				...values,
				_secrets: secrets,
				_providers: await providerSettingsRows(ctx),
				_canManagePayments: isAdmin(routeCtx),
				_emailConfigured: !!ctx.email,
			});
		},
	},

	// Stripe health check — used by the Settings page "Test connection" button.
	"admin/stripe/ping": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can check payment settings.");
			const ctx = getCtx(routeCtx, _c);
			// A key typed on the Settings page is checked before it is saved; it is never stored.
			const { secretKey: typed } = (routeCtx.input ?? {}) as { secretKey?: unknown };
			if (typed !== undefined && (typeof typed !== "string" || !STRIPE_SECRET_KEY.test(typed))) {
				return json({ ok: false, error: "That is not a Stripe secret key (sk_… or rk_…)." }, 400);
			}
			const client = typed ? { secretKey: typed } : await loadStripeClient(ctx);
			if (!client) {
				return json({ ok: false, error: "Stripe secret key not set" }, 400);
			}
			try {
				const account = await stripeCall<{
					id: string;
					charges_enabled?: boolean;
					payouts_enabled?: boolean;
				}>(ctx, { method: "GET", path: "/account", client });
				return json({
					ok: true,
					accountId: account.id,
					chargesEnabled: !!account.charges_enabled,
					payoutsEnabled: !!account.payouts_enabled,
				});
			} catch (err) {
				const error = err instanceof Error ? err.message : "Ping failed";
				return json({ ok: false, error: error.split(client.secretKey).join("[redacted]") }, 502);
			}
		},
	},

	// Any registered provider's "Test connection" button (Stripe keeps
	// admin/stripe/ping). One read-only call with the saved credentials.
	// Outcomes the button shows (no key saved, rejected, unreachable) are
	// 200 with ok: false; only a bad request is an error status.
	"admin/payments/check-connection": {
		handler: async (routeCtx: RouteContext, _c?: PluginContext) => {
			if (!isAdmin(routeCtx)) return adminOnly("Only an admin can check payment settings.");
			const ctx = getCtx(routeCtx, _c);
			const { providerId } = (routeCtx.input ?? {}) as { providerId?: unknown };
			const provider = typeof providerId === "string" ? getPaymentProvider(providerId) : undefined;
			if (!provider?.checkConnection) {
				return json(
					{
						error: {
							code: "NO_CONNECTION_CHECK",
							message: "This provider has no connection check.",
						},
					},
					400,
				);
			}
			const creds = await loadPaymentProviderCredentials(ctx.kv, provider.id);
			if (!creds) {
				return json({ ok: false, message: `Save the ${provider.label} secret key first.` });
			}
			try {
				return json(await provider.checkConnection(ctx, creds));
			} catch (err) {
				let error = err instanceof Error ? err.message : String(err);
				for (const secret of [creds.secretKey, creds.webhookSecret]) {
					if (secret) error = error.split(secret).join("[redacted]");
				}
				ctx.log.warn("Payment provider connection check failed", {
					providerId: provider.id,
					error,
				});
				return json({
					ok: false,
					message: `Couldn't reach ${provider.label}. Try again in a moment.`,
				});
			}
		},
	},

	// Single-key settings validator — used by the settings form for
	// real-time inline error feedback without hitting the full save path.
	"admin/settings/validate": {
		permission: EDITOR_ROUTE_PERMISSION,
		handler: async (routeCtx: RouteContext) => {
			const body = (routeCtx.input ?? {}) as { key?: string; value?: unknown };
			if (!body.key) return json({ ok: false, error: "key required" }, 400);
			const result = validateSettingsKey(body.key, body.value, providerCredentialSpec);
			if (result.ok && body.key === "storefrontSkin" && result.value !== "") {
				const ids = await knownSkinIds(getCtx(routeCtx));
				if (!ids.has(result.value as string)) {
					return json({
						ok: false,
						error: `storefrontSkin "${String(result.value)}" is not a built-in or uploaded skin`,
					});
				}
			}
			if (result.ok && body.key === "paymentProvider") {
				const providerError = unregisteredProviderError(result.value);
				if (providerError) return json({ ok: false, error: providerError });
			}
			if (result.ok) return json({ ok: true, value: result.value });
			return json({ ok: false, error: result.error });
		},
	},
};

// Re-exports for other modules that need the canonical lists.
export { SETTINGS_KEYS, SECRET_SETTINGS_KEYS, normalizeCurrencyList };

// Re-exports so phase 16 reports + dashboard widgets can reuse helpers.
export { add, money, sub, zero };
export type { Money };
