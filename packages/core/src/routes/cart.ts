/**
 * Cart routes — all public.
 *
 *   GET    /cart                         — current cart (creates if missing)
 *   POST   /cart/items                   — add line item { productId, variantId?, quantity }
 *   PATCH  /cart/item?lineId={id}        — update qty
 *   DELETE /cart/item?lineId={id}        — remove
 *   POST   /cart/coupon                  — apply { code }
 *   DELETE /cart/coupon/remove?code={code} — remove
 *   POST   /cart/shipping-location       — minimal ship-to {country, region?, postalCode?, area?} (hosted checkout)
 *   GET    /cart/shipping-regions        — regions and areas the shipping zones name, by country (hosted checkout)
 *   POST   /cart/shipping-address        — full address → recalc tax (embedded checkout)
 *   POST   /cart/shipping-methods        — list available rates for current ship-to
 *   POST   /cart/shipping-method         — set method id
 *   POST   /cart/currency                — switch (only if cart empty)
 *   GET    /cart/restore?token={token}   — abandoned-cart recovery link
 *
 * Ids ride as query strings because emdash's plugin route registry
 * is exact-match — it has no `:param` matcher. See `cart/item` for the
 * path-fallback we leave for stale links.
 *
 * The session id is read from the request cookies (`dashcommerce_sid`) and
 * created lazily in `resolveSessionId`, on the first write: `GET /cart`
 * never starts a session. Runtime (`sandbox-entry.ts`)
 * registers these under `/_emdash/api/plugins/dashcommerce/cart*`.
 *
 * Any handler that calls `getOrCreate` must attach `setCookie` from
 * `resolveSessionId` on the response when present; otherwise the first
 * write (e.g. add-to-cart) is stored under a session id the browser
 * never receives, and the next GET uses a new empty cart.
 */

import type { PluginContext, RouteContext, StorageCollection } from "emdash";
import { verifyRestoreToken } from "../abandoned-cart/recover";
import { recalculate } from "../cart/calculate";
import { readPricingPolicy } from "../cart/pricing-policy";
import { getCart, getOrCreate, newCart, save, switchCurrency } from "../cart/store";
import { refreshAppliedCoupons } from "../coupons/refresh";
import { resolveDiscount, validateCoupon } from "../coupons/validate";
import { regionCode, regionLabel, regionName } from "../data/regions";
import { canPayOnDelivery } from "../orders/pay-on-delivery";
import { normalizeProductFields } from "../products/normalize";
import { resolvePrice } from "../products/pricing";
import { isVariantOfProduct } from "../products/variant-guard";
import { getVariant } from "../products/variants";
import {
	calculateRates,
	checkedRegion,
	methodsForAddress,
	resolveShippingRates,
	zoneAreas,
	zoneRegions,
} from "../shipping/calculate";
import { areaError, tidyArea } from "../shipping/areas";
import { isPlausiblePostcode, POSTCODE_MAX_LENGTH } from "../shipping/postcodes";
import type {
	CartLineItem,
	CartState,
	Coupon,
	CurrencyCode,
	ProductFields,
	ProductVariant,
	ShippingMethod,
	ShippingZone,
} from "../types";
import { randomId } from "../util/ids";
import { requiresShipping } from "../products/types";
import { getVendor } from "../vendors/onboarding";
import {
	ONE_SELLER_PER_CART,
	SELLER_UNAVAILABLE,
	isMarketplace,
	oneSellerPerCart,
	vendorSellBlock,
} from "../vendors/readiness";
import {
	platformShippedItems,
	refreshVendorShipping,
	vendorShipToCountries,
} from "../vendors/shipping";
import { readLiveOnHand, recordStamp } from "../inventory/stock";
import { sumActiveLocksForProduct } from "../cart/lock";
import { startingCurrencyFor } from "../astro/starting-currency";

// Cart routes must return HTTP 4xx on failure — returning a plain
// `{ error }` object gets serialized as `{ status: 200, body: { error } }`
// by emdash's adapter, and storefront `fetch()` treats that as success.
// The storefront then either shows stale state or dispatches
// cart-updated events with no actual mutation. Always hand back a
// proper `Response` for both the error and success paths so the wire
// shape is predictable.
function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
	return new Response(JSON.stringify(body), {
		...init,
		headers: {
			"Content-Type": "application/json",
			...(init.headers ?? {}),
		},
	});
}

/** Attach Set-Cookie when `resolveSessionId` minted a new id (no cookie on the request). */
function withSessionCookie(setCookie: string | undefined, init: ResponseInit = {}): ResponseInit {
	if (!setCookie) return init;
	return {
		...init,
		headers: {
			...(init.headers as Record<string, string> | undefined),
			"Set-Cookie": setCookie,
		},
	};
}

async function readZones(ctx: PluginContext): Promise<ShippingZone[]> {
	const zonesStore = (
		ctx.storage as unknown as {
			shipping_zones: {
				query(opts: { limit: number }): Promise<{ items: Array<{ id: string; data: ShippingZone }> }>;
			};
		}
	).shipping_zones;
	return (await zonesStore.query({ limit: 200 })).items.map((r) => ({ ...r.data, id: r.id }));
}

/** The address with its region checked against the zones (see `checkedRegion`). */
function withCheckedRegion<A extends { country?: string; region?: unknown }>(
	address: A,
	zones: ShippingZone[],
): A {
	const region = typeof address.region === "string" ? address.region : "";
	return { ...address, region: checkedRegion(address.country ?? "", region, zones) };
}

function errorResponse(message: string, status = 400, setCookie?: string): Response {
	return jsonResponse({ error: message }, withSessionCookie(setCookie, { status }));
}

const SID_COOKIE = "dashcommerce_sid";

/**
 * The cart's currency, for server-rendered pages: they read it (see
 * `storefrontCurrency` in `@dashcommerce/core/astro`) and pass it to the
 * product components, so prices match the cart. Not a secret, and never
 * trusted for pricing: the cart itself stays the source of truth.
 */
export const CURRENCY_COOKIE = "dashcommerce_currency";

function currencyCookie(currency: string): string {
	return `${CURRENCY_COOKIE}=${encodeURIComponent(currency)}; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`;
}

/**
 * A cart response. Also sets the currency cookie, and the session cookie
 * when `resolveSessionId` minted a new id. Uses `Headers` so both
 * `Set-Cookie` values survive.
 */
function cartResponse(cart: CartState, setCookie?: string): Response {
	const headers = new Headers({ "Content-Type": "application/json" });
	if (setCookie) headers.append("Set-Cookie", setCookie);
	if (cart?.currency) headers.append("Set-Cookie", currencyCookie(cart.currency));
	return new Response(JSON.stringify({ cart }), { headers });
}

// randomId moved to util/ids.ts; see import above.

export function resolveSessionId(req: Request): { sessionId: string; setCookie?: string } {
	const cookie = req.headers.get("cookie") ?? "";
	const match = cookie.match(new RegExp(`(?:^|; )${SID_COOKIE}=([^;]+)`));
	if (match && match[1]) return { sessionId: decodeURIComponent(match[1]) };
	const sessionId = randomId();
	return {
		sessionId,
		setCookie: `${SID_COOKIE}=${sessionId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`,
	};
}

/**
 * A new cart's currency: the visitor's country's starting currency when the
 * shop maps one (`settings:currencyByCountry`), otherwise the default.
 * Lazy, so a request with a cart already reads no settings for it.
 */
function startingCurrency(ctx: PluginContext, request: Request): () => Promise<CurrencyCode> {
	return async () =>
		(await startingCurrencyFor(request, (key) => ctx.kv.get(`settings:${key}`))) as CurrencyCode;
}

/**
 * Live units available to put in the cart, or null when stock is not
 * tracked. Subtracts other sessions' checkout locks. Backorders of
 * `"yes"` or `"notify"` skip the cap.
 */
async function availableToSell(
	ctx: PluginContext,
	productId: string,
	fields: ProductFields,
	variant: ProductVariant | null,
	record?: unknown,
): Promise<number | null> {
	if (fields.backorders !== "no") return null;
	const contentQuantity =
		variant && variant.stockQuantity !== null
			? variant.stockQuantity
			: fields.manageStock
				? fields.stockQuantity
				: null;
	if (contentQuantity === null) return null;
	const baselineAt = variant?.updatedAt ?? recordStamp(record);
	const onHand =
		(await readLiveOnHand(ctx, productId, {
			variantId: variant?.id,
			contentQuantity,
			...(baselineAt ? { baselineAt } : {}),
		})) ?? 0;
	let locked = 0;
	try {
		locked = await sumActiveLocksForProduct(ctx, productId, variant?.id);
	} catch {
		locked = 0;
	}
	return onHand - locked;
}

/**
 * Load a product from the host content collection by ULID or slug.
 *
 * emdash stores the ULID as the DB primary key; `ctx.content.get`
 * expects that ULID. Callers (storefront forms, islands) may pass
 * either the ULID (preferred, from `entry.data.id`) or the slug
 * (from `entry.id` in live-collection mode). We try ULID first, fall
 * back to a slug-scoped list scan.
 *
 * Returns `null` when nothing matches or the entry isn't published.
 */
async function loadProduct(ctx: PluginContext, idOrSlug: string) {
	const content = ctx.content;
	if (!content) return null;
	// Fast path: try as ULID.
	let record = await content.get("products", idOrSlug);
	if (!record) {
		// Slug fallback: list() is the only way to query by slug from
		// the plugin content API today. Scanning 200 is enough — large
		// catalogues should be passing the ULID (the UI already has it
		// from the entry envelope).
		const list = await content.list("products", { limit: 200 });
		const hit = list.items.find((r) => r.slug === idOrSlug || r.id === idOrSlug);
		record = hit ?? null;
	}
	if (!record || record.status !== "published") return null;
	return record;
}

async function refreshCartShippingItems(ctx: PluginContext, lines: CartLineItem[]) {
	const ids = [...new Set(lines.map((line) => line.productId))];
	const products = await Promise.all(ids.map((id) => ctx.content?.get("products", id)));
	const shipping = new Map<string, boolean>();
	for (const product of products) {
		if (product?.status === "published") {
			shipping.set(product.id, requiresShipping(normalizeProductFields(product.data)));
		}
	}
	return lines.map((line) => {
		const current = shipping.get(line.productId);
		return current === undefined ? line : { ...line, isDigital: !current };
	});
}

async function allShippingRows<T>(store: StorageCollection<T>) {
	const rows: Array<T & { id: string }> = [];
	let cursor: string | undefined;
	do {
		const page = await store.query({ limit: 100, cursor });
		rows.push(...page.items.map(({ id, data }) => ({ ...data, id })));
		cursor = page.hasMore ? (page.cursor ?? undefined) : undefined;
	} while (cursor);
	return rows;
}

/**
 * Why a postcode sent to a cart route is refused, or null when it is fine:
 * absent, empty, or short plain text (see `shipping/postcodes`). Shipping
 * zones match on it, so it is checked wherever a ship-to address is saved.
 */
function postcodeError(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") return "postalCode must be text";
	if (!isPlausiblePostcode(value.trim())) {
		return `postalCode must be up to ${POSTCODE_MAX_LENGTH} letters, digits, spaces or hyphens`;
	}
	return null;
}

/**
 * Why an `area` sent to a cart route is refused, or null when it is fine:
 * absent, or plain text of at most 80 characters (see `shipping/areas`).
 */
function areaInputError(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") return "area must be text";
	const error = areaError(value);
	return error ? `area ${error}` : null;
}

/**
 * The address with `area`, when given, as its `city`: the area is where
 * the shopper is, and orders and receipts already show the city.
 */
function withArea<A extends { city?: string }>(address: A, area: unknown): A {
	return typeof area === "string" ? { ...address, city: tidyArea(area) } : address;
}

export const cartRoutes = {
	"cart/delivery": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const { request } = routeCtx;
			const headers = { "Cache-Control": "private, no-store" };
			if (request.method !== "GET")
				return Response.json(
					{ error: "Method not allowed" },
					{
						status: 405,
						headers: { ...headers, Allow: "GET" },
					},
				);
			const ctx = (_ctx ?? routeCtx) as PluginContext;
			const { sessionId } = resolveSessionId(request);
			const cart = await getCart(ctx, sessionId);
			if (!cart?.items.length)
				return Response.json({ digitalOnly: false, destinations: [] }, { headers });
			const items = await refreshCartShippingItems(ctx, cart.items);
			if (items.every((item) => item.isDigital)) {
				return Response.json({ digitalOnly: true, destinations: [] }, { headers });
			}
			// A country is offered when every vendor shipping their own lines has a
			// rule for it and, if the platform ships any lines, so does the platform.
			const vendorCountries = await vendorShipToCountries(ctx, items, cart.currency);
			const platformItems = await platformShippedItems(ctx, items);
			if (vendorCountries && platformItems.every((item) => item.isDigital)) {
				const destinations = [...vendorCountries]
					.sort()
					.map((country) => ({ country, anyRegion: true, regions: [], excludedRegions: [] }));
				return Response.json({ digitalOnly: false, destinations }, { headers });
			}
			const stores = ctx.storage as unknown as {
				shipping_zones: StorageCollection<ShippingZone>;
				shipping_methods: StorageCollection<ShippingMethod>;
			};
			const [zones, methods] = await Promise.all([
				allShippingRows(stores.shipping_zones),
				allShippingRows(stores.shipping_methods),
			]);
			const couponsGiveFreeShipping = cart.coupons.some(
				(coupon) => coupon.freeShipping && !coupon.vendorId,
			);
			const regionsByCountry = new Map<string, Set<string>>();
			for (const zone of zones) {
				for (const location of zone.locations) {
					const regions = regionsByCountry.get(location.country) ?? new Set<string>();
					// As codes, so "Lagos" and "NG-LA" on two zones list once.
					for (const region of location.regions ?? []) {
						regions.add(regionCode(location.country, region));
					}
					regionsByCountry.set(location.country, regions);
				}
			}
			const destinations = [...regionsByCountry]
				.filter(([country]) => !vendorCountries || vendorCountries.has(country.toUpperCase()))
				.sort(([a], [b]) => a.localeCompare(b))
				.flatMap(([country, configured]) => {
					const supportsRegion = (region: string) => {
						// The methods checkout would offer there, pickups of broader
						// zones included, so this list agrees with the options.
						const offered = methodsForAddress(
							{ country, region, city: "", line1: "", firstName: "", lastName: "", postalCode: "" },
							zones,
							methods,
						);
						return (
							offered !== null &&
							calculateRates({
								items: platformItems,
								currency: cart.currency,
								methods: offered.methods,
								couponsGiveFreeShipping,
							}).length > 0
						);
					};
					const anyRegion = supportsRegion("");
					const regions = [...configured].filter(supportsRegion).sort();
					const excludedRegions = anyRegion
						? [...configured].filter((region) => !supportsRegion(region)).sort()
						: [];
					return anyRegion || regions.length
						? [{ country, anyRegion, regions, excludedRegions }]
						: [];
				});
			return Response.json({ digitalOnly: false, destinations }, { headers });
		},
	},
	cart: {
		public: true,
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			// A new shopper reading the cart gets an empty one, with nothing saved
			// and no session. Pages read the cart as they load, so a session
			// started here could arrive after the shopper's first add to cart
			// and replace theirs. The first write starts it.
			if (setCookie) {
				return cartResponse(newCart(sessionId, await startingCurrency(ctx, routeCtx.request)()));
			}
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			// Re-run recalculate so policy changes made after the cart was
			// last mutated (tax rate, shipping cost, etc.) show up on reads.
			// Pure and cheap — no product re-pricing here.
			const policy = await readPricingPolicy(ctx);
			const repriced = recalculate(cart, policy);
			// Only persist if the totals actually changed, to avoid bumping
			// `updatedAt` on every GET and thrashing the abandoned-cart cron.
			const changed =
				repriced.taxTotal.amount !== cart.taxTotal.amount ||
				repriced.total.amount !== cart.total.amount ||
				repriced.subtotal.amount !== cart.subtotal.amount ||
				repriced.shippingTotal.amount !== cart.shippingTotal.amount ||
				repriced.inclusiveTax?.rate !== cart.inclusiveTax?.rate ||
				repriced.inclusiveTax?.label !== cart.inclusiveTax?.label ||
				repriced.inclusiveTax?.source !== cart.inclusiveTax?.source ||
				JSON.stringify(repriced.taxLines) !== JSON.stringify(cart.taxLines);
			const out = changed ? await save(ctx, repriced) : cart;
			return cartResponse(out);
		},
	},

	"cart/items": {
		public: true,
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const body = routeCtx.input as {
				productId?: string;
				variantId?: string;
				quantity?: number;
			};
			if (!body.productId) return errorResponse("productId required", 400);
			const qty = Math.max(1, Math.floor(body.quantity ?? 1));

			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));

			const product = await loadProduct(ctx, body.productId);
			if (!product) {
				return errorResponse("Product not found or unavailable", 404, setCookie);
			}

			// emdash stores commerce fields under their snake_case slugs.
			// Normalize into our camelCase ProductFields shape before any
			// downstream read.
			const fields = normalizeProductFields(product.data as Record<string, unknown>);

			if (fields.vendorId) {
				const vendor = await getVendor(ctx, fields.vendorId);
				if (await vendorSellBlock(ctx, vendor, requiresShipping(fields))) {
					return jsonResponse(SELLER_UNAVAILABLE, withSessionCookie(setCookie, { status: 409 }));
				}
			}
			if (
				cart.items.some((item) => (item.vendorId || null) !== (fields.vendorId || null)) &&
				(await oneSellerPerCart(ctx))
			) {
				return jsonResponse(ONE_SELLER_PER_CART, withSessionCookie(setCookie, { status: 409 }));
			}

			// Resolve product id to the content ULID so variant.productId checks
			// are stable even when the client passed a slug.
			const productId = product.id;

			if (fields.type === "variable" && !body.variantId) {
				return errorResponse("Choose a variant for this product", 400, setCookie);
			}

			let variant = null;
			if (body.variantId) {
				variant = await getVariant(ctx, body.variantId);
				if (!isVariantOfProduct(variant, productId)) {
					return errorResponse(
						"Variant does not belong to this product or is inactive",
						400,
						setCookie,
					);
				}
			}

			const priced = resolvePrice({
				product: fields,
				variant,
				currency: cart.currency,
			});
			if (!priced) {
				const available = Object.keys(fields.prices ?? {});
				const enabled = (await ctx.kv.get<string[]>("settings:enabledCurrencies")) ?? [];
				const switchable = available.filter((c) => enabled.length === 0 || enabled.includes(c));
				const hint =
					switchable.length > 0
						? `Try switching the storefront currency to ${switchable.join(", ")}.`
						: "Ask the shop operator to price this product in your currency.";
				return jsonResponse(
					{
						error: `This product isn't priced in ${cart.currency}. ${hint}`,
						code: "currency_not_priced",
						cartCurrency: cart.currency,
						availableCurrencies: available,
						switchableCurrencies: switchable,
					},
					withSessionCookie(setCookie, { status: 409 }),
				);
			}

			const available = await availableToSell(ctx, productId, fields, variant, product);
			const existing = cart.items.find(
				(i) => i.productId === productId && i.variantId === body.variantId,
			);
			const nextQty = (existing?.quantity ?? 0) + qty;
			if (available !== null && nextQty > available) {
				return jsonResponse(
					{
						error: `only ${Math.max(0, available)} available`,
						code: "insufficient_stock",
						available: Math.max(0, available),
					},
					withSessionCookie(setCookie, { status: 409 }),
				);
			}

			let items: CartLineItem[];
			if (existing) {
				items = cart.items.map((i) =>
					i === existing
						? {
								...i,
								quantity: nextQty,
								lineSubtotal: {
									currency: i.unitPrice.currency,
									amount: i.unitPrice.amount * nextQty,
								},
							}
						: i,
				);
			} else {
				const lineId = randomId();
				const weightGrams = variant?.weightGrams ?? fields.weightGrams;
				const imageMediaId = variant?.imageMediaId;
				const newItem: CartLineItem = {
					lineId,
					productId,
					...(body.variantId ? { variantId: body.variantId } : {}),
					quantity: qty,
					unitPrice: priced.unit,
					lineSubtotal: {
						currency: priced.unit.currency,
						amount: priced.unit.amount * qty,
					},
					title: fields.title,
					isDigital: !requiresShipping(fields),
					...(fields.vendorId ? { vendorId: fields.vendorId } : {}),
					...(fields.subscriptionConfig ? { subscriptionConfig: fields.subscriptionConfig } : {}),
					...(fields.shippingClassSlug !== null
						? { shippingClassSlug: fields.shippingClassSlug }
						: {}),
					...(weightGrams !== null && weightGrams !== undefined ? { weightGrams } : {}),
					...(imageMediaId ? { imageMediaId } : {}),
				};
				items = [...cart.items, newItem];
			}

			// Coupons first: a vendor's free-shipping coupon decides their fee.
			const withCoupons = await refreshAppliedCoupons(ctx, { ...cart, items });
			const refreshed = await refreshVendorShipping(ctx, withCoupons);
			const updated = recalculate(refreshed, await readPricingPolicy(ctx));
			const saved = await save(ctx, updated);
			return cartResponse(saved, setCookie);
		},
	},

	/**
	 * Empty the cart without destroying the session (coupons, shipping
	 * selection, and stored contact info are all dropped — anything the
	 * server-side `recalculate()` pipeline would need to re-derive from
	 * zero items is cleared). Leaves the `dashcommerce_sid` cookie in
	 * place so the browser can keep adding to the same logical cart.
	 *
	 * Accepts POST or DELETE. Returns the freshly-empty cart so the UI
	 * can sync without a follow-up GET.
	 */
	"cart/clear": {
		public: true,
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const method = routeCtx.request.method.toUpperCase();
			if (method !== "POST" && method !== "DELETE") {
				return errorResponse("Use POST or DELETE to clear the cart", 405);
			}
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			const emptied: CartState = {
				...cart,
				items: [],
				coupons: [],
				shippingMethod: undefined,
				vendorShipping: undefined,
				unshippableLineIds: undefined,
			};
			const saved = await save(ctx, recalculate(emptied, await readPricingPolicy(ctx)));
			return cartResponse(saved, setCookie);
		},
	},

	"cart/currency": {
		public: true,
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const body = routeCtx.input as { currency?: string };
			if (!body.currency) return errorResponse("currency required", 400);
			const code = body.currency.toUpperCase();

			// Guard against arbitrary currency codes — only accept codes the
			// operator has explicitly enabled in settings.
			const enabled = (await ctx.kv.get<string[]>("settings:enabledCurrencies")) ?? [];
			if (enabled.length > 0 && !enabled.includes(code)) {
				return errorResponse(`Currency ${code} is not enabled for this store`, 400);
			}

			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			try {
				const next = switchCurrency(cart, code);
				const saved = await save(ctx, next);
				return cartResponse(saved, setCookie);
			} catch (err) {
				return errorResponse(
					err instanceof Error ? err.message : "Could not switch currency",
					409,
					setCookie,
				);
			}
		},
	},

	"cart/shipping-address": {
		public: true,
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const body = routeCtx.input as { address?: CartState["shippingAddress"]; area?: unknown };
			if (!body.address) return errorResponse("address required", 400);
			const badInput = postcodeError(body.address.postalCode) ?? areaInputError(body.area);
			if (badInput) return errorResponse(badInput, 400);
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			const updated = recalculate(
				await refreshVendorShipping(ctx, {
					...cart,
					shippingAddress: withCheckedRegion(
						withArea(body.address, body.area),
						await readZones(ctx),
					),
				}),
				await readPricingPolicy(ctx),
			);
			const saved = await save(ctx, updated);
			return cartResponse(saved, setCookie);
		},
	},

	/**
	 * Stamp customer email + billing address onto the cart. For sites
	 * where shipping = billing, a single POST after the address form is
	 * enough. Also accepts an optional `shippingAddress` so callers can
	 * set both in one round trip. An optional `area` becomes the shipping
	 * address's `city`.
	 */
	"cart/contact": {
		public: true,
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const body = routeCtx.input as {
				email?: string;
				billingAddress?: CartState["billingAddress"];
				shippingAddress?: CartState["shippingAddress"];
				notes?: string;
				area?: unknown;
			};
			const badInput =
				postcodeError(body.shippingAddress?.postalCode) ?? areaInputError(body.area);
			if (badInput) return errorResponse(badInput, 400);
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			const next: CartState = { ...cart };
			if (body.email) next.customerEmail = body.email;
			if (body.billingAddress) next.billingAddress = body.billingAddress;
			if (body.shippingAddress) {
				next.shippingAddress = withCheckedRegion(
					withArea(body.shippingAddress, body.area),
					await readZones(ctx),
				);
			}
			if (body.notes !== undefined) next.notes = body.notes;
			const updated = recalculate(
				await refreshVendorShipping(ctx, next),
				await readPricingPolicy(ctx),
			);
			const saved = await save(ctx, updated);
			return cartResponse(saved, setCookie);
		},
	},

	/**
	 * Update quantity on an existing cart line (PATCH) or remove the
	 * line entirely (DELETE). Quantity <= 0 on PATCH also removes.
	 *
	 * Wire shape: `cart/item?lineId={id}` — emdash's plugin route
	 * registry does an exact key match and has no `:param` matcher,
	 * so ids ride as query-string. The route is keyed `cart/item`
	 * (singular) to sit next to the collection endpoint `cart/items`
	 * (plural, the POST add-to-cart handler). We still parse a
	 * trailing path segment as a last-resort fallback so legacy links
	 * don't die.
	 */
	"cart/item": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const url = new URL(routeCtx.request.url);
			const qsLineId = url.searchParams.get("lineId");
			const parts = url.pathname.split("/").filter(Boolean);
			const itemsIdx = parts.lastIndexOf("items");
			const itemIdx = parts.lastIndexOf("item");
			const pathLineId =
				itemIdx !== -1 ? parts[itemIdx + 1] : itemsIdx !== -1 ? parts[itemsIdx + 1] : undefined;
			const lineId = qsLineId ?? pathLineId;
			if (!lineId) return errorResponse("lineId required", 400);

			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));

			const method = routeCtx.request.method.toUpperCase();
			let items: CartLineItem[];
			if (method === "DELETE") {
				items = cart.items.filter((i) => i.lineId !== lineId);
			} else {
				const body = routeCtx.input as { quantity?: number };
				const qty = Math.max(0, Math.floor(body.quantity ?? 0));
				if (qty === 0) {
					items = cart.items.filter((i) => i.lineId !== lineId);
				} else {
					const line = cart.items.find((i) => i.lineId === lineId);
					if (line) {
						const product = await loadProduct(ctx, line.productId);
						if (product) {
							const fields = normalizeProductFields(product.data as Record<string, unknown>);
							const variant = line.variantId ? await getVariant(ctx, line.variantId) : null;
							const available = await availableToSell(ctx, product.id, fields, variant, product);
							if (available !== null && qty > available) {
								return jsonResponse(
									{
										error: `only ${Math.max(0, available)} available`,
										code: "insufficient_stock",
										available: Math.max(0, available),
									},
									withSessionCookie(setCookie, { status: 409 }),
								);
							}
						}
					}
					items = cart.items.map((i) =>
						i.lineId === lineId
							? {
									...i,
									quantity: qty,
									lineSubtotal: {
										currency: i.unitPrice.currency,
										amount: i.unitPrice.amount * qty,
									},
								}
							: i,
					);
				}
			}

			if (!cart.items.some((i) => i.lineId === lineId)) {
				return errorResponse("Cart line not found", 404, setCookie);
			}

			// Coupons first: a vendor's free-shipping coupon decides their fee.
			const withCoupons = await refreshAppliedCoupons(ctx, { ...cart, items });
			const refreshed = await refreshVendorShipping(ctx, withCoupons);
			const updated = recalculate(refreshed, await readPricingPolicy(ctx));
			const saved = await save(ctx, updated);
			return cartResponse(saved, setCookie);
		},
	},

	/**
	 * Apply a coupon code. Rejects if the code doesn't exist, is
	 * expired, violates the cart's min/max constraints, or — for
	 * fixed-currency coupons — doesn't match the cart currency.
	 */
	"cart/coupon": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const body = routeCtx.input as { code?: string };
			if (!body.code) return errorResponse("code required", 400);
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));

			const couponsStore = (
				ctx.storage as unknown as {
					coupons: {
						query(opts: { where: Record<string, string>; limit: number }): Promise<{
							items: Array<{ id: string; data: Coupon }>;
						}>;
					};
				}
			).coupons;
			const result = await couponsStore.query({
				where: { code: body.code.toUpperCase() },
				limit: 1,
			});
			const row = result.items[0];
			if (!row) return errorResponse("Coupon not found", 404, setCookie);
			const coupon: Coupon = { ...row.data, id: row.id };

			const marketplace = await isMarketplace(ctx);
			const validation = validateCoupon(coupon, { cart, marketplace });
			if (!validation.ok) {
				return errorResponse(validation.reason, 409, setCookie);
			}

			try {
				const applied = resolveDiscount(coupon, cart, undefined, marketplace);
				const nextCart: CartState = {
					...cart,
					coupons: [...cart.coupons.filter((c) => c.code !== applied.code), applied],
				};
				const updated = recalculate(
					await refreshVendorShipping(ctx, nextCart),
					await readPricingPolicy(ctx),
				);
				const saved = await save(ctx, updated);
				return cartResponse(saved, setCookie);
			} catch (err) {
				return errorResponse(
					err instanceof Error ? err.message : "Could not apply coupon",
					409,
					setCookie,
				);
			}
		},
	},

	/**
	 * DELETE /cart/coupon?code={CODE}  — remove an applied coupon.
	 *
	 * The id rides as a query param because emdash's plugin route
	 * registry is exact-match. See `cart/items` above.
	 */
	"cart/coupon/remove": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const url = new URL(routeCtx.request.url);
			const qsCode = url.searchParams.get("code");
			const parts = url.pathname.split("/").filter(Boolean);
			const idx = parts.lastIndexOf("coupon");
			const pathCode = idx !== -1 ? parts[idx + 1] : undefined;
			const code = qsCode ?? pathCode;
			if (!code) return errorResponse("code required", 400);
			if (routeCtx.request.method.toUpperCase() !== "DELETE") {
				return errorResponse("Use DELETE to remove a coupon", 405);
			}
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			const nextCart: CartState = {
				...cart,
				coupons: cart.coupons.filter((c) => c.code.toUpperCase() !== code.toUpperCase()),
			};
			const updated = recalculate(
				await refreshVendorShipping(ctx, nextCart),
				await readPricingPolicy(ctx),
			);
			const saved = await save(ctx, updated);
			return cartResponse(saved, setCookie);
		},
	},

	/**
	 * Lightweight "where does this ship to?" endpoint used by the
	 * hosted-checkout pre-flight form. Accepts just `{country, region?,
	 * postalCode?}`, writes a placeholder `shippingAddress` on the cart
	 * so that zone-picking + rate calc can run before we redirect the
	 * customer to Stripe's page. The remaining address fields
	 * (name/line1/city/region) will be populated post-redirect from
	 * `checkout.session.completed`.
	 *
	 * The postcode is optional, as many addresses have none. It is kept
	 * when given, for zones and tax rates that match on postcodes; an
	 * address without one matches only zones that don't list postcodes.
	 *
	 * The region is the ISO 3166-2 subdivision part (`30` for Nairobi City,
	 * `KE-30`), asked for only when a zone names regions in the country
	 * (see `cart/shipping-regions`). An empty region means "elsewhere": the
	 * address then matches only zones that cover the whole country. Without
	 * a `region` field the cart keeps its region if the country is
	 * unchanged, and drops it if not. `KE-30` is taken as `30`, and a region
	 * no zone names is stored as no region (see `checkedRegion`);
	 * `cart/contact` and `cart/shipping-address` check theirs the same way.
	 *
	 * The area is the town, district or estate (`Westlands`), stored as the
	 * address's `city` and matched against the areas zones list. An empty
	 * area means "somewhere else"; without an `area` field the city is kept.
	 *
	 * Contrast with `cart/contact`, which requires the full address
	 * because the embedded-Elements flow has nowhere else to collect
	 * it.
	 */
	"cart/shipping-location": {
		public: true,
		handler: async (routeCtx: RouteContext, ctx: PluginContext) => {
			const body = (routeCtx.input ?? {}) as {
				country?: string;
				region?: unknown;
				postalCode?: unknown;
				area?: unknown;
			};
			const country = typeof body.country === "string" ? body.country.trim().toUpperCase() : "";
			if (!/^[A-Z]{2}$/.test(country)) {
				return errorResponse("country (ISO-2) required", 400);
			}
			const badInput = postcodeError(body.postalCode) ?? areaInputError(body.area);
			if (badInput) return errorResponse(badInput, 400);
			const postalCode = typeof body.postalCode === "string" ? body.postalCode.trim() : "";
			if (
				body.region !== undefined &&
				(typeof body.region !== "string" || body.region.trim().length > 64)
			) {
				return errorResponse("region must be a short text code", 400);
			}
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			const prior = cart.shippingAddress;
			const region =
				typeof body.region === "string"
					? checkedRegion(country, body.region, await readZones(ctx))
					: prior?.country === country
						? (prior.region ?? "")
						: "";
			const nextCart: CartState = {
				...cart,
				items: await refreshCartShippingItems(ctx, cart.items),
				shippingAddress: {
					firstName: prior?.firstName ?? "",
					lastName: prior?.lastName ?? "",
					line1: prior?.line1 ?? "",
					...(prior?.line2 ? { line2: prior.line2 } : {}),
					city: typeof body.area === "string" ? tidyArea(body.area) : (prior?.city ?? ""),
					region,
					postalCode,
					country,
				},
				// Clear any stale chosen method — rates need recomputing
				// for the new location.
				shippingMethod: undefined,
			};
			const updated = recalculate(
				await refreshVendorShipping(ctx, nextCart),
				await readPricingPolicy(ctx),
			);
			const saved = await save(ctx, updated);
			return cartResponse(saved, setCookie);
		},
	},

	/**
	 * The regions the shipping zones name, by country, with their names:
	 * `{ countries: { KE: { label: "County", regions: [{ code: "30",
	 * name: "Nairobi City" }] } } }`. Hosted checkout asks for a region only
	 * for a country listed here, so shops without regional zones see no
	 * change. `areas` lists the areas zones name, by country: `{ KE: {
	 * country: [...], regions: { "30": ["Kilimani", "Westlands"] } } }`;
	 * hosted checkout offers them where they apply.
	 */
	"cart/shipping-regions": {
		public: true,
		handler: async (_routeCtx: RouteContext, ctx: PluginContext) => {
			const zonesStore = (
				ctx.storage as unknown as {
					shipping_zones: {
						query(opts: {
							limit: number;
						}): Promise<{ items: Array<{ id: string; data: ShippingZone }> }>;
					};
				}
			).shipping_zones;
			const zones = (await zonesStore.query({ limit: 200 })).items.map((r) => r.data);
			const countries: Record<
				string,
				{ label: string; regions: Array<{ code: string; name: string }> }
			> = {};
			for (const [country, codes] of Object.entries(zoneRegions(zones))) {
				countries[country] = {
					label: regionLabel(country),
					regions: codes
						.map((code) => ({ code, name: regionName(country, code) }))
						.sort((a, b) => a.name.localeCompare(b.name)),
				};
			}
			return jsonResponse({ countries, areas: zoneAreas(zones) });
		},
	},

	/**
	 * Read the shipping rate options for the current cart's shipping
	 * address. Matches the address against configured zones (first
	 * match wins by `order`), then calls `calculateRates` with the
	 * zone's methods and the lines the platform ships. `required` is false
	 * when it ships none of them, as in a cart of vendors' items that each
	 * carry their own fee: checkout then needs no method. Registered live
	 * rate providers quote the platform lines they claim.
	 */
	"cart/shipping-methods": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			if (!cart.shippingAddress) {
				return jsonResponse({ options: [] }, withSessionCookie(setCookie));
			}
			const zonesStore = (
				ctx.storage as unknown as {
					shipping_zones: {
						query(opts: {
							limit: number;
						}): Promise<{ items: Array<{ id: string; data: ShippingZone }> }>;
					};
				}
			).shipping_zones;
			const methodsStore = (
				ctx.storage as unknown as {
					shipping_methods: {
						query(opts: {
							where?: Record<string, string | number>;
							limit: number;
						}): Promise<{ items: Array<{ id: string; data: ShippingMethod }> }>;
					};
				}
			).shipping_methods;

			const zones = (await zonesStore.query({ limit: 200 })).items.map((r) => ({
				...r.data,
				id: r.id,
			}));
			const items = await platformShippedItems(ctx, cart.items);
			const required = items.some((item) => !item.isDigital);
			// When every physical line is a vendor's there is nothing for the
			// platform to quote.
			if (!required && cart.items.some((item) => !item.isDigital)) {
				return jsonResponse({ options: [], required }, withSessionCookie(setCookie));
			}
			// Fetch all methods and filter in JS — EmDash's .where builds SQLite-style
			// SQL that breaks on Postgres (syntax error near "="). This fetch+filter
			// approach works across both databases.
			const offered = methodsForAddress(
				cart.shippingAddress,
				zones,
				(await methodsStore.query({ limit: 200 })).items.map((r) => ({ ...r.data, id: r.id })),
			);
			if (!offered) {
				return jsonResponse({ options: [], required }, withSessionCookie(setCookie));
			}
			const methods = offered.methods;

			const options = await resolveShippingRates({ ctx, cart: { ...cart, items }, methods });
			if (!canPayOnDelivery(cart, await readPricingPolicy(ctx))) {
				for (const option of options) option.payOnDelivery = undefined;
			}
			return jsonResponse({ options, required }, withSessionCookie(setCookie));
		},
	},

	/**
	 * Pick a shipping method. Body: { methodId }.
	 */
	"cart/shipping-method": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const body = routeCtx.input as { methodId?: string };
			if (!body.methodId) return errorResponse("methodId required", 400);
			const { sessionId, setCookie } = resolveSessionId(routeCtx.request);
			const cart = await getOrCreate(ctx, sessionId, startingCurrency(ctx, routeCtx.request));
			if (!cart.shippingAddress) {
				return errorResponse("Set a shipping address first", 409, setCookie);
			}
			const zonesStore = (
				ctx.storage as unknown as {
					shipping_zones: {
						query(opts: {
							limit: number;
						}): Promise<{ items: Array<{ id: string; data: ShippingZone }> }>;
					};
				}
			).shipping_zones;
			const methodsStore = (
				ctx.storage as unknown as {
					shipping_methods: {
						get(id: string): Promise<ShippingMethod | null>;
						query(opts: {
							where?: Record<string, string | number>;
							limit: number;
						}): Promise<{ items: Array<{ id: string; data: ShippingMethod }> }>;
					};
				}
			).shipping_methods;
			const zones = (await zonesStore.query({ limit: 200 })).items.map((r) => ({
				...r.data,
				id: r.id,
			}));
			// Fetch all methods and filter in JS — EmDash's .where builds SQLite-style
			// SQL that breaks on Postgres (syntax error near "="). This fetch+filter
			// approach works across both databases.
			const offered = methodsForAddress(
				cart.shippingAddress,
				zones,
				(await methodsStore.query({ limit: 200 })).items.map((r) => ({ ...r.data, id: r.id })),
			);
			if (!offered) {
				return errorResponse("No shipping zone matches the address", 409, setCookie);
			}
			const options = await resolveShippingRates({
				ctx,
				cart: { ...cart, items: await platformShippedItems(ctx, cart.items) },
				methods: offered.methods,
			});
			const chosen = options.find((o) => o.methodId === body.methodId);
			if (!chosen) {
				return errorResponse("Invalid method for this cart", 409, setCookie);
			}
			const nextCart: CartState = {
				...cart,
				shippingMethod: {
					id: chosen.methodId,
					label: chosen.label,
					amount: chosen.amount,
					...(chosen.pickup ? { pickup: chosen.pickup } : {}),
					...(chosen.payOnDelivery ? { payOnDelivery: true } : {}),
				},
			};
			// Drops the method again when the platform ships none of the lines.
			const updated = recalculate(
				await refreshVendorShipping(ctx, nextCart),
				await readPricingPolicy(ctx),
			);
			const saved = await save(ctx, updated);
			return cartResponse(saved, setCookie);
		},
	},

	/**
	 * GET /cart/restore?token={SIGNED_TOKEN} — abandoned-cart recovery
	 * link lands here, we flip the cookie to the saved session.
	 *
	 * Token rides as a query param (exact-match route registry).
	 */
	"cart/restore": {
		public: true,
		handler: async (routeCtx: RouteContext, _ctx?: PluginContext) => {
			const ctx = (_ctx ?? (routeCtx as unknown as PluginContext)) as PluginContext;
			const url = new URL(routeCtx.request.url);
			const qsToken = url.searchParams.get("token");
			const parts = url.pathname.split("/").filter(Boolean);
			const tokenIdx = parts.lastIndexOf("restore");
			const pathToken = tokenIdx !== -1 ? parts[tokenIdx + 1] : undefined;
			const token = qsToken ?? pathToken;
			if (!token) {
				return new Response(JSON.stringify({ error: "Missing token" }), {
					status: 400,
					headers: { "Content-Type": "application/json" },
				});
			}
			const verified = await verifyRestoreToken(ctx, token);
			if (!verified.ok || !verified.sessionId) {
				return new Response(JSON.stringify({ error: `Invalid token: ${verified.reason}` }), {
					status: 401,
					headers: { "Content-Type": "application/json" },
				});
			}
			const cart = await getCart(ctx, verified.sessionId);
			if (!cart) {
				return new Response(JSON.stringify({ error: "Cart no longer exists" }), {
					status: 410,
					headers: { "Content-Type": "application/json" },
				});
			}
			const cookie = `${SID_COOKIE}=${verified.sessionId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`;
			return new Response(JSON.stringify({ cart }), {
				status: 200,
				headers: { "Content-Type": "application/json", "Set-Cookie": cookie },
			});
		},
	},
};
