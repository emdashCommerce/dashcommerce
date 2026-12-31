/**
 * How the Storefront text page lays out the registry: tabs by where the
 * shopper (or vendor) sees the text, then sections inside each tab.
 *
 * A key goes to the section that lists it in `keys`; otherwise to the first
 * section whose `prefixes` match it. Anything left over shows in an "Other"
 * tab, so a new registry key is never hidden.
 */

import {
	STOREFRONT_TEXT_GROUPS,
	type StorefrontTextEntry,
	type StorefrontTextGroup,
} from "../../astro/storefront-text";

export interface StorefrontTextSection {
	title: string;
	description?: string;
	keys?: readonly string[];
	prefixes?: readonly string[];
}

export interface StorefrontTextTab {
	id: string;
	title: string;
	description: string;
	sections: readonly StorefrontTextSection[];
}

const ck = (...names: string[]) => names.map((n) => `checkout.${n}`);

export const STOREFRONT_TEXT_TABS: readonly StorefrontTextTab[] = [
	{
		id: "header-footer",
		title: "Header & footer",
		description: "Text around every page. Menu labels stay in EmDash menus.",
		sections: [
			{
				title: "Announcement bar",
				description: "Used only when the Announcements collection is empty.",
				prefixes: ["header.announcement"],
			},
			{ title: "Header", prefixes: ["header."] },
			{ title: "Navigation", prefixes: ["nav."] },
			{
				title: "Footer newsletter",
				prefixes: ["footer.newsletter"],
				keys: [
					"footer.honeypot",
					"footer.subscribed",
					"footer.pending",
					"footer.already",
					"footer.subscribeError",
					"footer.subscribeNetwork",
				],
			},
			{ title: "Footer", prefixes: ["footer."] },
		],
	},
	{
		id: "catalog",
		title: "Home & catalog",
		description: "Home page, shop listing, categories and tags.",
		sections: [
			{ title: "Home page", prefixes: ["home."] },
			{ title: "Shop page", prefixes: ["shop."] },
			{ title: "Categories and tags", prefixes: ["category.", "tag."] },
			{
				title: "Empty and not found",
				description: "Shown when there is nothing to list.",
				keys: [
					"shop.emptySeed",
					"shop.emptyType",
					"shop.emptyTitle",
					"shop.emptyBody",
					"shop.emptyHomeTitle",
					"shop.emptyHomeBody",
					"shop.categoryEmptyBody",
					"shop.createProduct",
					"category.empty",
					"category.notFound",
					"tag.empty",
					"tag.emptyRich",
					"tag.nothingHere",
					"tag.notFound",
				],
			},
		],
	},
	{
		id: "product",
		title: "Product page",
		description: "Product details, buying, and reviews.",
		sections: [
			{ title: "Product details", prefixes: ["product."] },
			{
				title: "Buying",
				description: "Add to cart, variants, stock, and what goes wrong.",
				keys: [
					"product.addToCart",
					"product.adding",
					"product.buyNow",
					"product.pickVariant",
					"product.pickAttribute",
					"product.qty",
					"product.viewCart",
					"product.outOfStock",
					"product.soldOut",
					"product.cannotBuy",
					"product.noExternalLink",
					"product.switchCurrencyAdd",
					"product.switchCurrencyAria",
					"product.switchCurrencyFailed",
					"product.notEnoughStock",
					"product.notPriced",
					"product.addFailed",
					"product.missingId",
					"product.networkError",
				],
			},
			{ title: "Reviews", prefixes: ["reviews."] },
		],
	},
	{
		id: "cart",
		title: "Cart",
		description: "Cart page, cart drawer, totals, and coupons.",
		sections: [
			{ title: "Cart page and drawer", prefixes: ["cart."] },
			{
				title: "Totals",
				description: "Also used in checkout.",
				keys: [
					"cart.subtotal",
					"cart.discount",
					"cart.shipping",
					"cart.shippingNamed",
					"cart.shippingFree",
					"cart.tax",
					"cart.taxAtCheckout",
					"cart.taxIncluded",
					"cart.total",
					"cart.lineTotal",
					"cart.each",
				],
			},
			{
				title: "Cart errors",
				keys: [
					"cart.updateFailed",
					"cart.updateFailedGeneric",
					"cart.removeFailed",
					"cart.clearFailed",
					"cart.loadFailed",
					"cart.networkError",
				],
			},
			{ title: "Coupons", prefixes: ["coupon."] },
			{
				title: "Coupon messages",
				description: "Why a code was not accepted.",
				keys: [
					"coupon.rejected",
					"coupon.removeFailed",
					"coupon.inactive",
					"coupon.notYetActive",
					"coupon.expired",
					"coupon.minAmount",
					"coupon.maxAmount",
					"coupon.usageLimit",
					"coupon.alreadyUsed",
					"coupon.notCombinable",
					"coupon.noMatch",
					"coupon.notFound",
					"coupon.currencyMismatch",
				],
			},
		],
	},
	{
		id: "checkout",
		title: "Checkout",
		description: "Checkout steps, payment, and the order confirmation page.",
		sections: [
			{ title: "Page and setup", prefixes: ["checkout."] },
			{
				title: "Shipping",
				keys: ck(
					"shipToTitle",
					"shipToHintProvider",
					"shipToHintLocal",
					"country",
					"postal",
					"optional",
					"region",
					"regionChoose",
					"regionElsewhere",
					"pickup",
					"pickupTitle",
					"pickupFrom",
					"pickupHours",
					"pickupDirections",
					"getRates",
					"lookingUpRates",
					"chooseShipping",
					"noShipping",
					"daysRange",
					"daysMin",
					"saveLocationFailed",
					"loadRatesFailed",
					"saveMethodFailed",
				),
			},
			{
				title: "Your details and address",
				keys: ck(
					"yourDetails",
					"contactTitle",
					"contactHint",
					"email",
					"emailPlaceholder",
					"firstName",
					"lastName",
					"phone",
					"shippingAddress",
					"billingAddress",
					"sameAsShipping",
					"address",
					"addressPlaceholder",
					"addressLine1",
					"city",
					"cityShort",
					"stateRegion",
					"regionPlaceholder",
					"addressKindBilling",
					"addressKindFull",
					"saving",
					"saveFailed",
					"couldNotSaveDetails",
					"saveDetailsFailed",
				),
			},
			{
				title: "Payment",
				keys: ck(
					"paymentTitle",
					"paymentProvider",
					"payWith",
					"paySecurely",
					"payNow",
					"continueToPayment",
					"processing",
					"payHintChoice",
					"payHintOnPage",
					"payHintStripe",
					"payHintRedirect",
					"payHintStripePickup",
					"trialNote",
					"trialFirstPayment",
					"redirecting",
					"openingPayment",
					"openingProvider",
					"startFailed",
					"couldNotStart",
					"paymentFailed",
					"paymentNotCompleted",
					"noCheckoutUrl",
					"onPageMissing",
				),
			},
			{
				title: "Order summary",
				keys: ck("orderSummary", "loadingSummary", "lineItem", "totalLine"),
			},
			{
				title: "Order confirmation",
				description: "The page shoppers land on after paying.",
				prefixes: ["order."],
				keys: ck(
					"confirming",
					"orderNotFound",
					"thankYouOrder",
					"orderHeading",
					"paymentPending",
					"paymentStatusLine",
					"backToShop",
					"successTitle",
					"successMeta",
					"dueOnDelivery",
				),
			},
		],
	},
	{
		id: "account",
		title: "Account",
		description: "Account page, order lookup, downloads, and subscriptions.",
		sections: [
			{ title: "Account page", prefixes: ["account."] },
			{ title: "Order lookup", prefixes: ["lookup."] },
			{ title: "Downloads", prefixes: ["downloads."] },
			{ title: "Subscriptions", prefixes: ["sub."] },
		],
	},
	{
		id: "order-emails",
		title: "Order emails",
		description:
			"Emails to shoppers. Most have a formatted part and a plain-text part marked (text); both are plain text, never HTML.",
		sections: [
			{
				title: "Every email",
				description: "Greeting and footer used in all shopper emails.",
				keys: ["email.hi", "email.hiNamed", "email.footer"],
			},
			{ title: "Order receipt", prefixes: ["email.receipt."] },
			{ title: "Abandoned cart", prefixes: ["email.abandoned."] },
			{ title: "Refund", prefixes: ["email.refund."] },
			{ title: "Failed payment", prefixes: ["email.dunning."] },
			{ title: "Subscription renewal", prefixes: ["email.renewal."] },
			{ title: "Subscription started", prefixes: ["email.subscriptionStarted."] },
			{ title: "Subscription link", prefixes: ["email.subscriptionLink."] },
			{ title: "Review request", prefixes: ["email.review."] },
			{ title: "Counter payment link", prefixes: ["email.counterLink."] },
		],
	},
	{
		id: "vendor-emails",
		title: "Vendor emails",
		description: "Emails to marketplace vendors.",
		sections: [
			{
				title: "Every vendor email",
				keys: ["email.vendor.hi", "email.vendor.there"],
			},
			{
				title: "Invitation",
				prefixes: ["email.vendor.invite"],
				keys: ["email.vendor.complete"],
			},
			{
				title: "Approved",
				prefixes: ["email.vendor.activated"],
				keys: ["email.vendor.openDashboard"],
			},
			{ title: "Payout sent", prefixes: ["email.payout."] },
		],
	},
	{
		id: "journal",
		title: "Journal",
		description: "Blog listing and posts.",
		sections: [
			{ title: "Journal pages", prefixes: ["blog."] },
			{
				title: "Empty and not found",
				keys: [
					"blog.empty",
					"blog.emptyBody",
					"blog.emptyArticle",
					"blog.categoryEmpty",
					"blog.createPost",
					"blog.notFound",
					"blog.loadFailed",
				],
			},
		],
	},
];

export interface LaidOutSection {
	title: string;
	description?: string;
	entries: StorefrontTextEntry[];
}

export interface LaidOutTab {
	id: string;
	title: string;
	description: string;
	sections: LaidOutSection[];
}

/** Place every registry entry; sections with nothing in them are dropped. */
export function layOutStorefrontText(
	groups: readonly StorefrontTextGroup[] = STOREFRONT_TEXT_GROUPS,
	tabs: readonly StorefrontTextTab[] = STOREFRONT_TEXT_TABS,
): LaidOutTab[] {
	// Each source section next to the one it fills, in page order.
	const pairs: { from: StorefrontTextSection; to: LaidOutSection }[] = [];
	const out: LaidOutTab[] = tabs.map((tab) => ({
		id: tab.id,
		title: tab.title,
		description: tab.description,
		sections: tab.sections.map((from) => {
			const to: LaidOutSection = { title: from.title, description: from.description, entries: [] };
			pairs.push({ from, to });
			return to;
		}),
	}));
	const listed = new Map<string, LaidOutSection>();
	for (const { from, to } of pairs) for (const key of from.keys ?? []) listed.set(key, to);
	const other: LaidOutSection = { title: "Other", entries: [] };
	for (const entry of groups.flatMap((g) => g.keys)) {
		const section =
			listed.get(entry.key) ??
			pairs.find(({ from }) => from.prefixes?.some((p) => entry.key.startsWith(p)))?.to;
		(section ?? other).entries.push(entry);
	}
	if (other.entries.length > 0) {
		out.push({
			id: "other",
			title: "Other",
			description: "Text not yet placed in a tab.",
			sections: [other],
		});
	}
	for (const tab of out) tab.sections = tab.sections.filter((s) => s.entries.length > 0);
	return out;
}

type TextMap = Record<string, string>;

/** `base` with `keys` taken from `from`; a key `from` lacks is removed. Save is takeKeys(saved, draft), discard takeKeys(draft, saved). */
export function takeKeys(base: TextMap, from: TextMap, keys: readonly string[]): TextMap {
	const out = { ...base };
	for (const key of keys) {
		if (Object.hasOwn(from, key)) out[key] = from[key] as string;
		else delete out[key];
	}
	return out;
}

/** The keys among `keys` whose draft differs from what is saved. */
export function unsavedKeys(saved: TextMap, draft: TextMap, keys: readonly string[]): string[] {
	return keys.filter((key) => (draft[key] ?? "") !== (saved[key] ?? ""));
}
