/**
 * Stripe delivers a connected account's events (`account.updated`,
 * `payout.*`) only through a "Connected accounts" destination, which signs
 * with its own `whsec_`. The webhook accepts an event that either the main
 * secret or that Connect secret verifies.
 */

import { describe, expect, it } from "bun:test";
import type { PluginContext, RouteContext } from "emdash";
import { renderToStaticMarkup } from "react-dom/server";
import { GroupBody } from "../src/admin/pages/SettingsPage";
import { adminApiRoutes } from "../src/routes/admin-api";
import { validateSettings } from "../src/settings/schema";
import type { Vendor } from "../src/types";
import { ADMIN_USER, EDITOR_USER, deliverWebhook, makeRouteContext } from "./helpers/route-harness";

const MAIN = "whsec_main_destination";
const CONNECT = "whsec_connected_accounts";

async function stripeSignature(payload: string, secret: string): Promise<string> {
	const t = Math.floor(Date.now() / 1000);
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
	return `t=${t},v1=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function vendor(): Vendor {
	return {
		id: "v1",
		stripeAccountId: "acct_vendor1",
		name: "Vendor One",
		email: "v1@example.com",
		onboardingStatus: "pending",
		platformFeePercent: 0,
		detailsSubmitted: false,
		chargesEnabled: false,
		payoutsEnabled: false,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

function marketplace(kv: Record<string, unknown> = {}) {
	const harness = makeRouteContext({
		"settings:paymentProvider": "stripe",
		"settings:stripeSecretKey": "sk_test_connect",
		"settings:stripeWebhookSecret": MAIN,
		"settings:stripeConnectWebhookSecret": CONNECT,
		"settings:connectEnabled": true,
		...kv,
	});
	harness.getCol("vendors").set("v1", vendor() as unknown as Record<string, unknown>);
	return harness;
}

const accountUpdated = (id: string) =>
	JSON.stringify({
		id,
		type: "account.updated",
		account: "acct_vendor1",
		data: {
			object: {
				id: "acct_vendor1",
				object: "account",
				details_submitted: true,
				charges_enabled: true,
				payouts_enabled: true,
			},
		},
	});

async function send(ctx: PluginContext, payload: string, secret: string) {
	return deliverWebhook(ctx, payload, {
		"stripe-signature": await stripeSignature(payload, secret),
	});
}

describe("the Connect webhook secret", () => {
	it("accepts an account.updated signed with the Connect secret, and the vendor can sell", async () => {
		const { ctx, getCol } = marketplace();
		const res = await send(ctx, accountUpdated("evt_connect_1"), CONNECT);
		expect(res.status).toBe(200);
		const stored = getCol("vendors").get("v1") as unknown as Vendor;
		expect(stored.chargesEnabled).toBe(true);
		expect(stored.onboardingStatus).toBe("active");
	});

	it("still accepts an event signed with the main secret", async () => {
		const { ctx } = marketplace();
		const res = await send(ctx, accountUpdated("evt_main_1"), MAIN);
		expect(res.status).toBe(200);
	});

	it("refuses an event that neither secret verifies, and changes nothing", async () => {
		const { ctx, getCol } = marketplace();
		const res = await send(ctx, accountUpdated("evt_forged_1"), "whsec_someone_else");
		expect(res.status).toBe(400);
		expect((getCol("vendors").get("v1") as unknown as Vendor).chargesEnabled).toBe(false);
		expect(getCol("stripe_events").size).toBe(0);
	});

	it("refuses a Connect-signed event when no Connect secret is saved", async () => {
		const { ctx } = marketplace({ "settings:stripeConnectWebhookSecret": null });
		const res = await send(ctx, accountUpdated("evt_connect_2"), CONNECT);
		expect(res.status).toBe(400);
	});

	it("ignores anything but a connected account's own account.updated or payout.* on the Connect secret", async () => {
		const { ctx, getCol } = marketplace();
		const otherTypes = [
			// A vendor can cause events on their own account; none may act on the store.
			JSON.stringify({
				id: "evt_pi_from_vendor",
				type: "payment_intent.succeeded",
				account: "acct_vendor1",
				data: { object: { id: "pi_x", object: "payment_intent", status: "succeeded" } },
			}),
			// account.updated about an account other than the one it came from.
			JSON.stringify({
				id: "evt_other_account",
				type: "account.updated",
				account: "acct_attacker",
				data: { object: { id: "acct_vendor1", object: "account", charges_enabled: true } },
			}),
			// payout.* with no connected account.
			JSON.stringify({
				id: "evt_platform_payout",
				type: "payout.paid",
				data: { object: { id: "po_1", object: "payout" } },
			}),
		];
		for (const payload of otherTypes) {
			const res = await send(ctx, payload, CONNECT);
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({ received: true, ignored: true });
		}
		expect((getCol("vendors").get("v1") as unknown as Vendor).chargesEnabled).toBe(false);
		expect(getCol("stripe_events").size).toBe(0);
		expect(getCol("orders").size).toBe(0);
	});

	it("records a redelivered event once, whichever secret signed it", async () => {
		const { ctx, getCol } = marketplace();
		const payload = accountUpdated("evt_twice");
		expect((await send(ctx, payload, CONNECT)).status).toBe(200);
		expect((await send(ctx, payload, MAIN)).status).toBe(200);
		expect(getCol("stripe_events").size).toBe(1);
	});
});

describe("the Connect webhook secret setting", () => {
	it("takes a whsec_ value only", () => {
		expect(validateSettings({ stripeConnectWebhookSecret: "whsec_abc" }).ok).toBe(true);
		const bad = validateSettings({ stripeConnectWebhookSecret: "sk_test_abc" });
		expect(bad.ok).toBe(false);
		expect(bad.errors.stripeConnectWebhookSecret).toContain("whsec_");
	});

	async function call(ctx: PluginContext, user: unknown, method: string, input?: unknown) {
		const routeCtx = {
			request: new Request("http://test/admin/settings", { method }),
			input,
			user,
		} as unknown as RouteContext;
		const handler = adminApiRoutes["admin/settings"].handler as (
			r: RouteContext,
			c: PluginContext,
		) => Promise<Response>;
		const res = await handler(routeCtx, ctx);
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	it("is saved by an admin and never sent back, only whether it is set", async () => {
		const { ctx, kvStore } = makeRouteContext({});
		const saved = await call(ctx, ADMIN_USER, "POST", { stripeConnectWebhookSecret: CONNECT });
		expect(saved.status).toBe(200);
		expect(kvStore.get("settings:stripeConnectWebhookSecret")).toBe(CONNECT);
		const got = await call(ctx, ADMIN_USER, "GET");
		expect(JSON.stringify(got.body)).not.toContain(CONNECT);
		expect((got.body._secrets as Record<string, unknown>).stripeConnectWebhookSecret).toEqual({
			isSet: true,
			hint: "••••unts",
		});
	});

	it("is admin-only", async () => {
		const { ctx, kvStore } = makeRouteContext({});
		const res = await call(ctx, EDITOR_USER, "POST", { stripeConnectWebhookSecret: CONNECT });
		expect(res.status).toBe(403);
		expect(kvStore.has("settings:stripeConnectWebhookSecret")).toBe(false);
	});
});

describe("the Connect webhook secret field", () => {
	const saved = {
		_secrets: {},
		_providers: [],
	} as unknown as Parameters<typeof GroupBody>[0]["saved"];

	function connectCard(connectEnabled: boolean): string {
		return renderToStaticMarkup(
			<GroupBody
				group="connect"
				saved={saved}
				draft={{}}
				errors={{}}
				enabledCurrencies={[]}
				connectEnabled={connectEnabled}
				stripeActive
				setField={() => {}}
				disabled={false}
			/>,
		);
	}

	it("shows under the platform fee while multi-vendor is on", () => {
		const html = connectCard(true);
		expect(html).toContain("Connected accounts webhook secret");
		expect(html.indexOf("Platform fee")).toBeLessThan(
			html.indexOf("Connected accounts webhook secret"),
		);
	});

	it("is hidden while multi-vendor is off", () => {
		expect(connectCard(false)).not.toContain("Connected accounts webhook secret");
	});
});
