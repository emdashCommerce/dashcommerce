import { describe, expect, it } from "bun:test";
import { accountRoutes } from "../src/routes/account";
import { signedIn } from "./helpers/accounts-harness";

const save = accountRoutes["account/addresses"];
const remove = accountRoutes["account/addresses/delete"];
const address = {
	firstName: " Ada ",
	lastName: "Lovelace",
	line1: "1 Analytical Way",
	city: "London",
	region: "",
	postalCode: "N1 9GU",
	country: "GB",
};
const customer = (h: Awaited<ReturnType<typeof signedIn>>) =>
	h.getCol("customers").get(h.customerId) as Record<string, unknown>;

describe("account addresses", () => {
	it("saves an address and makes it the default", async () => {
		const h = await signedIn();
		const res = await h.call(save, { cookie: h.cookie, input: { address, makeDefault: true } });
		expect(res.status).toBe(200);
		const { address: saved } = (await res.json()) as { address: { id: string; firstName: string } };
		expect(saved.firstName).toBe("Ada");
		expect(customer(h).defaultShippingAddressId).toBe(saved.id);
		expect(h.getCol("customer_addresses").get(saved.id)).toMatchObject({
			customerId: h.customerId,
		});
	});

	it("refuses an address without a street or with an unknown country", async () => {
		const h = await signedIn();
		expect(
			(await h.call(save, { cookie: h.cookie, input: { address: { ...address, line1: " " } } }))
				.status,
		).toBe(400);
		expect(
			(await h.call(save, { cookie: h.cookie, input: { address: { ...address, country: "ZZ" } } }))
				.status,
		).toBe(400);
		expect(h.getCol("customer_addresses").size).toBe(0);
	});

	it("updating another buyer's address id is 404", async () => {
		const h = await signedIn();
		h.getCol("customer_addresses").set("addr_x", { ...address, customerId: "cust_other" });
		const res = await h.call(save, { cookie: h.cookie, input: { id: "addr_x", address } });
		expect(res.status).toBe(404);
		expect(
			(h.getCol("customer_addresses").get("addr_x") as Record<string, unknown>).customerId,
		).toBe("cust_other");
		expect((await h.call(remove, { cookie: h.cookie, input: { id: "addr_x" } })).status).toBe(404);
		expect(h.getCol("customer_addresses").has("addr_x")).toBe(true);
	});

	it("refuses an 11th address with 400 'You can save up to 10 addresses'", async () => {
		const h = await signedIn();
		for (let i = 0; i < 10; i++) {
			expect((await h.call(save, { cookie: h.cookie, input: { address } })).status).toBe(200);
		}
		const res = await h.call(save, { cookie: h.cookie, input: { address } });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "You can save up to 10 addresses" });
	});

	it("deleting the default address clears defaultShippingAddressId", async () => {
		const h = await signedIn();
		const { address: saved } = (await (
			await h.call(save, { cookie: h.cookie, input: { address, makeDefault: true } })
		).json()) as { address: { id: string } };
		expect(
			await (await h.call(remove, { cookie: h.cookie, input: { id: saved.id } })).json(),
		).toEqual({ ok: true });
		expect(h.getCol("customer_addresses").has(saved.id)).toBe(false);
		expect(customer(h).defaultShippingAddressId).toBeUndefined();
	});
});
