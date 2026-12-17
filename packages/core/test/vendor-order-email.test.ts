import { afterEach, describe, expect, it } from "bun:test";
import type { RouteContext } from "emdash";
import { format } from "../src/money";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { cartRoutes } from "../src/routes/cart";
import { checkoutRoutes } from "../src/routes/checkout";
import type { Order, SellerSplit, Vendor } from "../src/types";
import { deliverWebhook, makeRouteContext } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

const MOCK = {
	"settings:paymentProvider": "mock",
	"settings:mockSecretKey": "mock-secret-key",
	"settings:mockWebhookSecret": "test-secret",
	"settings:defaultCurrency": "KES",
	"settings:connectPlatformFeePercent": 10,
	"settings:flatTaxRatePercent": 10,
};
const SCRIPT = "Mug <script>alert(1)</script>";
const kes = (amount: number) => format({ currency: "KES", amount });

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

function vendor(id: string, platformFeePercent: number): Vendor {
	return {
		id,
		name: `Vendor ${id}`,
		email: `${id}@example.com`,
		onboardingStatus: "active",
		platformFeePercent,
		detailsSubmitted: true,
		chargesEnabled: true,
		payoutsEnabled: true,
		paymentAccounts: {
			mock: { accountReference: `RS_${id}`, status: "active", updatedAt: "2026-01-01T00:00:00Z" },
		},
		shippingRules: [{ countries: ["KE"], fee: { KES: 300 } }],
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

type Routes = Record<string, { handler: (routeCtx: RouteContext, ctx: never) => unknown }>;
type Mail = { to: string; subject: string; text: string; html: string };

/**
 * A split provider's store. v1 sells a physical mug whose title carries a
 * script tag, v2 sells the ticket as a download, and `prod_ticket` is the
 * store's own download.
 */
function store(send?: (message: Mail) => Promise<void>) {
	registerPaymentProvider({
		...createMockPaymentProvider(),
		capabilities: { splits: true, coupons: true },
	});
	const harness = makeRouteContext(MOCK);
	const { ctx, getCol } = harness;
	const mail: Mail[] = [];
	Object.assign(ctx, {
		plugin: { id: "dashcommerce" },
		email: {
			send:
				send ??
				(async (message: Mail) => {
					mail.push(message);
				}),
		},
	});
	const getProduct = ctx.content!.get.bind(ctx.content);
	ctx.content!.get = async (collection: string, id: string) => {
		const product = await getProduct(collection, id);
		if (!product || !id.endsWith(":v1")) return product;
		return { ...product, data: { ...product.data, title: SCRIPT, is_virtual: false } };
	};
	getCol("vendors").set("v1", vendor("v1", 0));
	getCol("vendors").set("v2", vendor("v2", 25));

	const call = async (routes: Routes, path: string, input: Record<string, unknown> = {}) => {
		const res = (await routes[path]!.handler(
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
	return {
		...harness,
		mail,
		/**
		 * Put the products in a cart, check out and deliver the paid webhook
		 * `times` times. `underpaidBy` makes the provider report less than the
		 * cart's total, which puts the order on hold.
		 */
		order: async (productIds: string[], { times = 1, shipTo = address, underpaidBy = 0 } = {}) => {
			for (const productId of productIds) {
				const quantity = productId.endsWith(":v1") ? 2 : 1;
				expect(
					(await call(cartRoutes as Routes, "cart/items", { productId, quantity })).status,
				).toBe(200);
			}
			const located = await call(cartRoutes as Routes, "cart/contact", {
				email: "shopper@example.com",
				billingAddress: shipTo,
				shippingAddress: shipTo,
			});
			const session = await call(checkoutRoutes as Routes, "checkout/create-session");
			expect(session.body.error).toBeUndefined();
			const orderDraftId = session.body.orderDraftId as string;
			const statuses: number[] = [];
			for (let delivery = 0; delivery < times; delivery += 1) {
				const res = await deliverWebhook(
					ctx,
					JSON.stringify({
						id: `evt_${orderDraftId}`,
						type: "charge.succeeded",
						orderDraftId,
						paymentReference: `pay_${orderDraftId}`,
						checkoutReference: `mock_ref_${orderDraftId}`,
						amount: located.body.cart.total.amount - underpaidBy,
						currency: "KES",
					}),
					{ "x-mock-signature": "signed" },
				);
				statuses.push(res.status);
			}
			const orders = [...getCol("orders").values()] as unknown as Order[];
			return { statuses, orders };
		},
	};
}

const splitOf = (order: Order, vendorId: string) =>
	order.sellerSplits?.find((split) => split.vendorId === vendorId) as SellerSplit;

describe("the new-order email to vendors", () => {
	it("sends each vendor on the order one email with their own lines and what they are paid", async () => {
		const s = store();

		const { orders } = await s.order(["prod_ticket:v1", "prod_ticket:v2", "prod_ticket"]);

		const order = orders[0]!;
		expect(order.sellerSplits).toHaveLength(3);
		expect(s.mail.map((message) => message.to).sort()).toEqual([
			"shopper@example.com",
			"v1@example.com",
			"v2@example.com",
		]);
		const v1 = s.mail.find((message) => message.to === "v1@example.com")!;
		const v2 = s.mail.find((message) => message.to === "v2@example.com")!;
		const mine = splitOf(order, "v1");
		const theirs = splitOf(order, "v2");
		// Two mugs for v1, one ticket for v2: every amount differs between them.
		expect(mine.itemsSubtotal.amount).toBe(300_000);
		expect(theirs.itemsSubtotal.amount).toBe(150_000);

		expect(v1.text).toContain(`2 × ${SCRIPT}`);
		expect(v1.html).toContain(">2×<");
		for (const body of [v1.text, v1.html]) {
			expect(body).toContain(order.orderNumber);
			for (const amount of [
				mine.itemsSubtotal,
				mine.discount,
				mine.shipping,
				mine.tax,
				mine.platformFee,
				mine.vendorAmount,
			]) {
				expect(body).toContain(format(amount));
			}
			expect(body).not.toContain("Matchday ticket");
			expect(body).not.toContain(format(theirs.vendorAmount));
			expect(body).not.toContain(format(theirs.platformFee));
			expect(body).not.toContain(format(theirs.tax));
			expect(body).not.toContain(format(order.total));
		}
		for (const body of [v2.text, v2.html]) {
			expect(body).toContain("Matchday ticket");
			expect(body).toContain(format(theirs.vendorAmount));
			expect(body).toContain(format(theirs.platformFee));
			expect(body).not.toContain("Mug");
			expect(body).not.toContain(format(mine.vendorAmount));
			expect(body).not.toContain(format(order.total));
		}
		expect(v1.text).toContain(`Paid to you: ${kes(mine.vendorAmount.amount)}`);
		expect(v1.subject).toContain(order.orderNumber);
	});

	it("gives the ship-to name and address to a vendor with a physical line only", async () => {
		const s = store();

		await s.order(["prod_ticket:v1", "prod_ticket:v2"]);

		const v1 = s.mail.find((message) => message.to === "v1@example.com")!;
		const v2 = s.mail.find((message) => message.to === "v2@example.com")!;
		for (const body of [v1.text, v1.html]) {
			for (const part of ["Ada Shopper", "1 Harbour Road", "Mombasa", "80100", "KE"]) {
				expect(body).toContain(part);
			}
		}
		for (const body of [v2.text, v2.html]) {
			for (const part of ["Ada", "Shopper", "Harbour", "Mombasa", "80100"]) {
				expect(body).not.toContain(part);
			}
		}
	});

	it("never carries the shopper's email or phone, or another vendor's name or account", async () => {
		const s = store();

		await s.order(["prod_ticket:v1", "prod_ticket:v2"]);

		const toVendors = s.mail.filter((message) => message.to !== "shopper@example.com");
		expect(toVendors).toHaveLength(2);
		for (const message of toVendors) {
			const other = message.to === "v1@example.com" ? "v2" : "v1";
			for (const body of [message.subject, message.text, message.html]) {
				expect(body).not.toContain("shopper@example.com");
				expect(body).not.toContain("254700111222");
				expect(body).not.toContain(`Vendor ${other}`);
				expect(body).not.toContain(`${other}@example.com`);
				expect(body).not.toContain("RS_");
			}
		}
	});

	it("escapes a product title in the HTML", async () => {
		const s = store();

		await s.order(["prod_ticket:v1"]);

		const v1 = s.mail.find((message) => message.to === "v1@example.com")!;
		expect(v1.html).not.toContain("<script>");
		expect(v1.html).toContain("Mug &lt;script&gt;alert(1)&lt;/script&gt;");
		expect(v1.text).toContain(SCRIPT);
	});

	it("escapes the shopper's name and address in the HTML", async () => {
		const s = store();

		await s.order(["prod_ticket:v1"], {
			shipTo: { ...address, firstName: "<b>Ada</b>", line1: '1 "Harbour" <i>Road</i>' },
		});

		const v1 = s.mail.find((message) => message.to === "v1@example.com")!;
		expect(v1.html).not.toContain("<b>");
		expect(v1.html).not.toContain("<i>");
		expect(v1.html).toContain("&lt;b&gt;Ada&lt;/b&gt;");
		expect(v1.html).toContain("1 &quot;Harbour&quot; &lt;i&gt;Road&lt;/i&gt;");
	});

	it("is not sent again when the provider repeats the webhook", async () => {
		const s = store();

		const { statuses, orders } = await s.order(["prod_ticket:v1", "prod_ticket:v2"], {
			times: 3,
		});

		expect(statuses).toEqual([200, 200, 200]);
		expect(orders).toHaveLength(1);
		expect(s.mail.map((message) => message.to).sort()).toEqual([
			"shopper@example.com",
			"v1@example.com",
			"v2@example.com",
		]);
	});

	it("is not sent for an order of the store's own products", async () => {
		const s = store();

		const { orders } = await s.order(["prod_ticket"]);

		expect(orders[0]?.sellerSplits).toBeUndefined();
		expect(s.mail.map((message) => message.to)).toEqual(["shopper@example.com"]);
	});

	it("does not fail the order when the mail transport throws", async () => {
		const s = store(async () => {
			throw new Error("smtp down");
		});

		const { statuses, orders } = await s.order(["prod_ticket:v1", "prod_ticket:v2"]);

		expect(statuses).toEqual([200]);
		expect(orders).toHaveLength(1);
		expect(orders[0]?.paymentStatus).toBe("paid");
	});

	it("still reaches the second vendor when the first vendor's email fails", async () => {
		const sent: string[] = [];
		const s = store(async (message) => {
			if (message.to === "v1@example.com") throw new Error("mailbox full");
			sent.push(message.to);
		});

		await s.order(["prod_ticket:v1", "prod_ticket:v2"]);

		expect(sent.sort()).toEqual(["shopper@example.com", "v2@example.com"]);
	});

	it("tells the vendor not to ship an order the store is holding for review", async () => {
		const s = store();

		const { orders } = await s.order(["prod_ticket:v1"], { underpaidBy: 500 });

		expect(orders[0]?.status).toBe("on-hold");
		const v1 = s.mail.find((message) => message.to === "v1@example.com")!;
		for (const body of [v1.text, v1.html]) {
			expect(body).toContain("on hold");
			expect(body).toContain("Do not ship");
		}
	});

	it("does not mention a hold on an ordinary order", async () => {
		const s = store();

		await s.order(["prod_ticket:v1"]);

		const v1 = s.mail.find((message) => message.to === "v1@example.com")!;
		expect(v1.text).not.toContain("on hold");
	});
});
