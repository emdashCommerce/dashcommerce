import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Shoppers buy with their email, not an account, so nothing links a
// customer to a login: a "Guest"/"Registered" label marked every buyer Guest.
describe("Customers list", () => {
	const page = readFileSync(
		fileURLToPath(new URL("../src/admin/pages/CustomersPage.tsx", import.meta.url)),
		"utf8",
	);

	it("does not label buyers Guest or Registered", () => {
		expect(page).not.toMatch(/"Guest"|Guest only|Registered only/);
	});
});
