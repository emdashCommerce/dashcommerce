/**
 * The Counter sale page's "Pay on their phone" screen: the notice that only
 * this screen saying Paid means paid, the QR code drawn by the page itself,
 * and share links that each carry the exact payment link.
 */

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { shareMessage } from "../src/admin/counter-share";
import {
	CurrencyChoice,
	PaidOnlyHere,
	PaymentQr,
	ShareLink,
	noResultsMessage,
} from "../src/admin/pages/CounterSalePage";
import { encodeQr, qrPath } from "../src/admin/qr";

const URL_ = "https://checkout.paystack.com/0peioxfhpn";
const share = {
	url: URL_,
	total: { amount: 160_000, currency: "KES" },
	shopName: "Corner Shop",
	customerPhone: "+254 712 345 678",
};
const sale = {
	orderDraftId: "a".repeat(32),
	status: "pending" as const,
	method: "link" as const,
	amount: 160_000,
	currency: "KES",
	paymentUrl: URL_,
};

/** What React writes for an attribute value. */
function attr(value: string): string {
	return value.replace(/&/g, "&amp;");
}

describe("Counter sale: Pay on their phone screen", () => {
	it("says a sale is paid only when this screen says Paid", () => {
		const html = renderToStaticMarkup(<PaidOnlyHere />);
		expect(html).toContain(
			"A sale is paid only when this screen says Paid — never because of a customer&#x27;s SMS or screenshot.",
		);
	});

	it("draws the QR code from the page's own code, with no outside image", () => {
		const html = renderToStaticMarkup(<PaymentQr url={URL_} />);
		const code = encodeQr(URL_);
		expect(html).toContain('aria-label="QR code for the payment link"');
		expect(html).toContain(`viewBox="0 0 ${code.size + 8} ${code.size + 8}"`);
		expect(html).toContain(`d="${qrPath(code)}"`);
		expect(html).not.toContain("<img");
		expect(html).not.toContain("http://");
	});

	it("offers WhatsApp, SMS, copy and the link itself, each with the exact link", () => {
		const html = renderToStaticMarkup(<ShareLink sale={sale} share={share} email="" />);
		const message = encodeURIComponent(shareMessage(share));
		expect(html).toContain(`href="${attr(`https://wa.me/254712345678?text=${message}`)}"`);
		expect(html).toContain(`href="${attr(`sms:+254712345678?&body=${message}`)}"`);
		expect(decodeURIComponent(message)).toContain(URL_);
		expect(html).toContain(`value="${URL_}"`);
		expect(html).toContain("Share on WhatsApp");
		expect(html).toContain("Send by SMS");
		expect(html).toContain("Copy link");
		expect(html).toContain("nothing is sent until you tap send");
	});

	it("says whether the link was emailed", () => {
		const sent = renderToStaticMarkup(
			<ShareLink sale={{ ...sale, linkEmailed: true }} share={share} email="fan@example.com" />,
		);
		expect(sent).toContain("The link was emailed to fan@example.com.");
		const failed = renderToStaticMarkup(
			<ShareLink sale={{ ...sale, linkEmailed: false }} share={share} email="fan@example.com" />,
		);
		expect(failed).toContain("The link couldn&#x27;t be emailed");
	});
});

describe("Counter sale: product search", () => {
	it("prompts to type before anything is typed", () => {
		expect(noResultsMessage("", "KES")).toBe("Type to find a product.");
		expect(noResultsMessage("  ", "KES")).toBe("Type to find a product.");
	});

	it("says nothing matches for a real search", () => {
		expect(noResultsMessage("mug", "KES")).toBe("No products priced in KES match.");
	});
});

describe("Counter sale: currency", () => {
	it("offers each currency the counter can sell in", () => {
		const html = renderToStaticMarkup(
			<CurrencyChoice currency="KES" currencies={["KES", "USD"]} locked={false} onChange={() => undefined} />,
		);
		expect(html).toContain("Currency");
		expect(html).toMatch(/<option value="KES"[^>]*selected=""[^>]*>KES<\/option>/);
		expect(html).toMatch(/<option value="USD"[^>]*>USD<\/option>/);
		expect(html).not.toContain("disabled");
	});

	it("is locked while products are in the sale", () => {
		const html = renderToStaticMarkup(
			<CurrencyChoice currency="KES" currencies={["KES", "USD"]} locked onChange={() => undefined} />,
		);
		expect(html).toContain("disabled");
		expect(html).toContain("Remove the products to sell in another currency.");
	});

	it("isn't shown with only one currency", () => {
		expect(
			renderToStaticMarkup(
				<CurrencyChoice currency="KES" currencies={["KES"]} locked={false} onChange={() => undefined} />,
			),
		).toBe("");
	});
});

describe("Counter sale: WhatsApp from a local Kenyan number", () => {
	it("addresses the WhatsApp link to 254…", () => {
		const html = renderToStaticMarkup(
			<ShareLink sale={sale} share={{ ...share, customerPhone: "0712 345 678", country: "KE" }} email="" />,
		);
		expect(html).toContain('href="https://wa.me/254712345678?text=');
	});
});
