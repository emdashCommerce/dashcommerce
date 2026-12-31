/**
 * An order says which variant was bought. A line's options (size, colour) and
 * SKU are recorded at checkout and shown wherever the order's items are: the
 * vendor's email, the receipt, the admin order page, the thank-you page and
 * the shopper's account.
 */

import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { renderToStaticMarkup } from "react-dom/server";
import { ItemsCard } from "../src/admin/pages/OrderDetailPage";
import { OrderItems } from "../src/astro/islands/AccountIsland";
import { OrderLines } from "../src/astro/islands/OrderSummaryIsland";
import { optionsText } from "../src/astro/item-options";
import { composeOrderReceipt } from "../src/emails/receipt";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes } from "../src/routes/checkout";
import { extensionApiRoutes } from "../src/routes/extension-api";
import { toPublicOrderItem } from "../src/routes/orders-public";
import type { Order, OrderItem, ProductVariant, Vendor } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const SECRET = "extension-secret-for-tests";
const kes = (amount: number) => ({ currency: "KES", amount });
const address = {
	firstName: "Ada",
	lastName: "Shopper",
	line1: "1 Harbour Road",
	city: "Mombasa",
	region: "",
	postalCode: "80100",
	country: "KE",
	phone: "+254700111222",
};

const vendor: Vendor = {
	id: "v1",
	name: "Vendor v1",
	email: "v1@example.com",
	onboardingStatus: "active",
	platformFeePercent: 0,
	detailsSubmitted: true,
	chargesEnabled: true,
	payoutsEnabled: true,
	paymentAccounts: {
		mock: { accountReference: "RS_v1", status: "active", updatedAt: "2026-01-01T00:00:00Z" },
	},
	shippingRules: [{ countries: ["KE"], fee: { KES: 300 } }],
	createdAt: "2026-01-01T00:00:00Z",
	updatedAt: "2026-01-01T00:00:00Z",
};

function variant(
	id: string,
	productId: string,
	attributes: Record<string, string>,
): ProductVariant {
	return {
		id,
		productId,
		sku: `SKU-${id}`,
		prices: { KES: { amount: 150_000 } },
		stockQuantity: null,
		weightGrams: null,
		attributes,
		isActive: true,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
	};
}

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;
type Mail = { to: string; subject: string; text: string; html: string };

/** A store where v1 sells `prod_ticket:v1` as a physical tee with two variants. */
function store() {
	registerPaymentProvider({
		...createMockPaymentProvider(),
		capabilities: { splits: true, coupons: true },
	});
	const harness = makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:mockSecretKey": "mock-secret-key",
		"settings:mockWebhookSecret": "test-secret",
		"settings:defaultCurrency": "KES",
		"settings:extensionSecret": SECRET,
	});
	const { ctx, getCol } = harness;
	const mail: Mail[] = [];
	Object.assign(ctx, {
		plugin: { id: "dashcommerce" },
		email: { send: async (message: Mail) => void mail.push(message) },
	});
	const { content } = ctx;
	if (!content) throw new Error("missing content");
	const getProduct = content.get.bind(content);
	content.get = async (collection: string, id: string) => {
		const product = await getProduct(collection, id);
		if (!product || !id.endsWith(":v1")) return product;
		return {
			...product,
			data: { ...product.data, title: "Logo tee", type: "variable", is_virtual: false },
		};
	};
	getCol("vendors").set("v1", vendor);
	for (const row of [
		variant("m", "prod_ticket:v1", { Size: "M", Colour: "Black" }),
		variant("l", "prod_ticket:v1", { Size: "L", Colour: "<b>White</b>" }),
	]) {
		getCol("product_variants").set(row.id, row);
	}

	const call = async (routes: Routes, path: string, input: Record<string, unknown> = {}) => {
		const res = (await routes[path]?.handler(
			{
				...ctx,
				input,
				request: new Request(`https://shop.example/${path}`, {
					method: "POST",
					headers: { Cookie: "dashcommerce_sid=s1" },
				}),
			} as RouteContext,
			ctx as never,
		)) as Response;
		// biome-ignore lint/suspicious/noExplicitAny: route bodies are read loosely in assertions
		return { status: res.status, body: (await res.json()) as any };
	};

	const add = async (productId: string, variantId?: string) => {
		const res = await call(cartRoutes as Routes, "cart/items", {
			productId,
			quantity: 1,
			...(variantId ? { variantId } : {}),
		});
		expect(res.status).toBe(200);
	};
	/** Check out the cart as it is and deliver the paid webhook. */
	const pay = async () => {
		const located = await call(cartRoutes as Routes, "cart/contact", {
			email: "shopper@example.com",
			billingAddress: address,
			shippingAddress: address,
		});
		const session = await call(checkoutRoutes as Routes, "checkout/create-session");
		expect(session.body.error).toBeUndefined();
		const orderDraftId = session.body.orderDraftId as string;
		const res = await deliverWebhook(
			ctx,
			JSON.stringify({
				id: `evt_${orderDraftId}`,
				type: "charge.succeeded",
				orderDraftId,
				paymentReference: `pay_${orderDraftId}`,
				checkoutReference: `mock_ref_${orderDraftId}`,
				amount: located.body.cart.total.amount,
				currency: "KES",
			}),
			{ "x-mock-signature": "signed" },
		);
		expect(res.status).toBe(200);
		const [orderId] = [...getCol("orders").keys()];
		const detail = (await extensionApiRoutes["extension/orders/item"].handler(
			{
				request: new Request(`https://shop.example/extension/orders/item?id=${orderId}`, {
					headers: { "x-dashcommerce-extension-secret": SECRET },
				}),
			} as RouteContext,
			ctx,
		)) as Response;
		return ((await detail.json()) as { items: OrderItem[] }).items;
	};
	return { ...harness, mail, add, pay };
}

describe("a paid order's items", () => {
	it("carry each variant's options and SKU", async () => {
		const s = store();
		await s.add("prod_ticket:v1", "m");
		await s.add("prod_ticket:v1", "l");

		const items = await s.pay();

		expect(items.map(({ variantId, sku, attributes }) => ({ variantId, sku, attributes }))).toEqual(
			[
				{ variantId: "m", sku: "SKU-m", attributes: { Size: "M", Colour: "Black" } },
				{ variantId: "l", sku: "SKU-l", attributes: { Size: "L", Colour: "<b>White</b>" } },
			],
		);
	});

	it("record the options as they are at checkout, not when the item was added", async () => {
		const s = store();
		await s.add("prod_ticket:v1", "m");
		s.getCol("product_variants").set(
			"m",
			variant("m", "prod_ticket:v1", { Size: "Medium", Colour: "Black" }),
		);

		const [item] = await s.pay();

		expect(item?.attributes).toEqual({ Size: "Medium", Colour: "Black" });
	});

	it("carry the product's own SKU and no options for a product without variants", async () => {
		const s = store();
		Object.assign(s.products.get("prod_ticket")?.data ?? {}, { sku: "TICKET" });
		await s.add("prod_ticket");

		const [item] = await s.pay();

		expect(item?.sku).toBe("TICKET");
		expect(item).not.toHaveProperty("attributes");
	});
});

describe("the emails for a paid order", () => {
	it("tell the vendor and the shopper which options were bought", async () => {
		const s = store();
		await s.add("prod_ticket:v1", "m");
		await s.add("prod_ticket:v1", "l");
		await s.pay();

		for (const to of ["v1@example.com", "shopper@example.com"]) {
			const message = s.mail.find((m) => m.to === to);
			expect(message?.text).toContain("1 × Logo tee (Size: M, Colour: Black) — ");
			expect(message?.html).toContain("Logo tee (Size: M, Colour: Black)");
			expect(message?.html).toContain("Logo tee (Size: L, Colour: &lt;b&gt;White&lt;/b&gt;)");
			expect(message?.html).not.toContain("<b>White</b>");
		}
	});
});

const item: OrderItem = {
	id: "item_1",
	orderId: "ord_1",
	productId: "prod_tee",
	variantId: "m",
	sku: "TEE-M",
	name: "Logo tee",
	attributes: { Size: "M", Colour: "Black" },
	quantity: 1,
	unitPrice: kes(1000),
	lineSubtotal: kes(1000),
	discountAmount: kes(0),
	taxAmount: kes(0),
	total: kes(1000),
	isDigital: false,
};
const { attributes: _attributes, ...plain } = item;

describe("where an order's items are shown", () => {
	it("the admin order page lists the options and the SKU", () => {
		const html = renderToStaticMarkup(<ItemsCard items={[item]} />);
		expect(html).toContain("Size: M, Colour: Black");
		expect(html).toContain("SKU TEE-M");
	});

	it("the thank-you page and the account list them, from the public item", () => {
		const shown = toPublicOrderItem(item);
		expect(shown.attributes).toEqual({ Size: "M", Colour: "Black" });
		expect(shown).not.toHaveProperty("sku");
		expect(renderToStaticMarkup(<OrderLines items={[shown]} />)).toContain(
			"Logo tee (Size: M, Colour: Black)",
		);
		expect(renderToStaticMarkup(<OrderItems items={[shown]} />)).toContain(
			"Logo tee (Size: M, Colour: Black)",
		);
	});

	it("an item without options, as on older orders, shows its name alone", () => {
		const shown = toPublicOrderItem(plain);
		expect(shown).not.toHaveProperty("attributes");
		expect(renderToStaticMarkup(<OrderLines items={[shown]} />)).not.toContain("(");
		const order = {
			orderNumber: "1001",
			currency: "KES",
			billingAddress: address,
			shippingAddress: address,
			subtotal: kes(1000),
			discountTotal: kes(0),
			shippingTotal: kes(0),
			taxLines: [],
			taxTotal: kes(0),
			total: kes(1000),
		} as unknown as Order;
		const receipt = composeOrderReceipt({ order, items: [plain], siteName: "Shop" });
		expect(receipt.text).toContain("1 × Logo tee — ");
	});

	it("optionsText is empty when there are none", () => {
		expect(optionsText(undefined)).toBe("");
		expect(optionsText({})).toBe("");
	});
});
