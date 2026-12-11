import { afterEach, expect, it } from "bun:test";
import { serveDownload } from "../src/downloads/serve";
import {
	createMockPaymentProvider,
	registerPaymentProvider,
	resetPaymentProviders,
} from "../src/payment-provider";
import { deliverWebhook, makeRouteContext, startCheckout } from "./helpers/route-harness";

afterEach(() => resetPaymentProviders());

it("emails a signed, single-use download link after verified payment", async () => {
	const { ctx, getCol } = makeRouteContext({
		"settings:paymentProvider": "mock",
		"settings:checkoutMode": "hosted",
		"settings:mockSecretKey": "mock-secret-key",
		"settings:mockWebhookSecret": "test-secret",
		"settings:downloadMaxUses": 1,
	});
	registerPaymentProvider(createMockPaymentProvider());
	const getProduct = ctx.content!.get.bind(ctx.content);
	const asset = "https://files.example/ticket.pdf";
	ctx.content!.get = async (...args) => {
		const product = await getProduct(...args);
		return (
			product && {
				...product,
				data: {
					...product.data,
					is_downloadable: true,
					downloadable_files: [{ name: "Ticket PDF", url: asset }],
				},
			}
		);
	};
	const emails: Array<{ html: string; text: string }> = [];
	Object.assign(ctx, {
		plugin: { id: "dashcommerce" },
		email: {
			async send(message: { html: string; text: string }) {
				emails.push(message);
			},
		},
	});
	const draft = await startCheckout(ctx, "download-email");
	const event = JSON.stringify({
		id: "evt_paid_download",
		type: "charge.succeeded",
		orderDraftId: draft,
		paymentReference: "pay_download",
		checkoutReference: `mock_ref_${draft}`,
		amount: 150_000,
		currency: "KES",
	});
	const headers = { "x-mock-signature": "signed" };
	expect((await deliverWebhook(ctx, event, headers)).status).toBe(200);
	expect((await deliverWebhook(ctx, event, headers)).status).toBe(200);
	expect(getCol("download_grants").size).toBe(1);
	expect(emails).toHaveLength(1);
	const [receipt] = emails;
	expect(receipt?.html).toContain("Ticket PDF");
	expect(receipt?.html).not.toContain(asset);
	const url = receipt?.text.match(/Ticket PDF: (https:\/\/\S+)/)?.[1];
	if (!url) throw new Error("Missing download link in receipt");
	const token = new URL(url).searchParams.get("token");
	if (!token) throw new Error("Missing signed download token");
	const { response } = await serveDownload(ctx, token);
	expect(response.status).toBe(302);
	expect(response.headers.get("location")).toBe(asset);
	expect(response.headers.get("referrer-policy")).toBe("no-referrer");
	expect((await serveDownload(ctx, token)).response.status).toBe(410);
});
