/**
 * Runs @dashcommerce/paystack through @dashcommerce/core's own route
 * handlers (create-session → webhook → order).
 *
 * The HTTP stub behaves like Paystack where it matters: initialize echoes
 * the reference it was given, and verify answers only for a reference that
 * initialize issued (404 otherwise), so a provider that verifies by the
 * wrong identifier fails here instead of in production.
 */

import { describe, expect, it } from "bun:test";
import { type CartState, type Order, dashcommerce } from "@dashcommerce/core";
import {
	getPaymentProvider,
	registerPaymentProvider,
	resolveProvider,
} from "@dashcommerce/core/payment-provider";
import sandbox from "@dashcommerce/core/sandbox";
import { registerPaystackProvider } from "../src/index";
import { paystackPaymentProvider } from "../src/provider";

/** A signed-in EmDash Admin (role 50): refunds and payment settings are admin-only. */
const ADMIN_USER = {
	id: "user_admin",
	email: "admin@example.com",
	name: "Admin",
	role: 50,
	createdAt: "2026-01-01T00:00:00.000Z",
};

const SECRET_KEY = "sk_test_1234567890abcdef";

async function sign(secret: string, payload: string): Promise<string> {
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(secret),
		{ name: "HMAC", hash: "SHA-512" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
	return Array.from(new Uint8Array(sig))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

interface FakePaystackOptions {
	/** Amount Paystack records as charged. Defaults to what initialize was asked for. */
	chargedAmount?: number;
	/** Status verify reports. Defaults to "success". */
	verifyStatus?: string;
	/** Number of verify calls that fail with a 503 before Paystack recovers. */
	verifyOutages?: number;
	/** Milliseconds verify takes to answer, so two deliveries can overlap. */
	verifyDelayMs?: number;
	/** Currencies the merchant's Paystack account is not enabled for. */
	refusedCurrencies?: string[];
	/** Whether the card's authorisation can be charged again. Defaults to true. */
	reusable?: boolean;
	/** Number of POST /subscription calls that fail with a 503 first. */
	subscriptionOutages?: number;
	/** Smallest refund Paystack accepts, in subunits; smaller ones get its 400. */
	minimumRefund?: number;
	/** Number of refunds Paystack creates but whose answer is lost (a 503). */
	lostRefundAnswers?: number;
}

/**
 * A Paystack stand-in that only knows the transactions it initialised,
 * requires the secret key on every call, and records what it charged.
 */
function fakePaystack(options: FakePaystackOptions = {}) {
	const transactions = new Map<
		string,
		{
			id: number;
			amount: number;
			currency: string;
			plan?: string;
			metadata?: unknown;
			channels?: unknown;
		}
	>();
	const refunds: Array<Record<string, unknown>> = [];
	// Plans by code, and the subscription Paystack creates when a plan's
	// first payment is initialised (the real API creates it once paid).
	const plans = new Map<string, { id: number; body: Record<string, unknown> }>();
	const subscriptions: Array<{
		planId: number;
		subscription_code: string;
		email_token: string;
		status: string;
		amount: number;
		next_payment_date: string;
		createdAt: string;
		payments_count?: number;
		plan: { plan_code: string; interval: string; currency: string };
	}> = [];
	/** Bodies of POST /subscription (subscriptions created by API, with a start date). */
	const subscriptionCreates: Array<Record<string, unknown>> = [];
	let subscriptionOutagesLeft = options.subscriptionOutages ?? 0;
	const subscriptionCalls: Array<{ action: string; code: unknown; token: unknown }> = [];
	let requests = 0;
	let nextId = 55443322;
	let lastInit: Record<string, unknown> | null = null;
	let lastCharge: Record<string, unknown> | null = null;
	const paymentRequests = new Map<
		string,
		{
			id: number;
			request_code: string;
			offline_reference: string;
			amount: number;
			currency: string;
			metadata: unknown;
			description: unknown;
			status: string;
			paid: boolean;
		}
	>();
	const terminalEvents: Array<{ path: string; body: unknown }> = [];
	/** Split groups created with POST /split, by code (counter sales must create none). */
	const splits = new Map<string, Record<string, unknown>>();
	let outagesLeft = options.verifyOutages ?? 0;
	let lostRefundAnswers = options.lostRefundAnswers ?? 0;
	let verifyCalls = 0;

	async function fetch(url: string, init?: RequestInit): Promise<Response> {
		requests++;
		const headers = new Headers(init?.headers);
		if (headers.get("Authorization") !== `Bearer ${SECRET_KEY}`) {
			return json({ status: false, message: "Invalid key" }, 401);
		}
		const { pathname, searchParams } = new URL(url);
		if (pathname === "/plan" && init?.method !== "GET") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			const intervals = ["daily", "weekly", "monthly", "quarterly", "biannually", "annually"];
			if (!intervals.includes(String(body.interval)) || !Number.isInteger(body.amount)) {
				return json({ status: false, message: "Invalid plan" }, 400);
			}
			const code = `PLN_${plans.size + 1}fake`;
			plans.set(code, { id: 9000 + plans.size, body });
			return json({
				status: true,
				message: "Plan created",
				data: { ...body, plan_code: code, id: plans.get(code)?.id },
			});
		}
		if (pathname.startsWith("/plan/")) {
			const plan = plans.get(decodeURIComponent(pathname.slice("/plan/".length)));
			if (!plan) return json({ status: false, message: "Plan not found" }, 404);
			return json({ status: true, message: "Plan retrieved", data: { ...plan.body, id: plan.id } });
		}
		if (pathname === "/subscription" && init?.method === "GET") {
			// As the live API, the filter is the plan's numeric id, not its code.
			const planId = Number(searchParams.get("plan"));
			const rows = subscriptions.filter((row) => row.planId === planId);
			return json({ status: true, message: "Subscriptions retrieved", data: rows });
		}
		if (pathname === "/subscription" && init?.method === "POST") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			subscriptionCreates.push(body);
			if (subscriptionOutagesLeft > 0) {
				subscriptionOutagesLeft--;
				return json({ status: false, message: "Service unavailable" }, 503);
			}
			const plan = plans.get(String(body.plan));
			if (!plan || !body.customer || !body.authorization) {
				return json({ status: false, message: "Invalid subscription" }, 400);
			}
			const start = new Date(String(body.start_date));
			if (body.start_date !== undefined && Number.isNaN(start.getTime())) {
				return json({ status: false, message: "Invalid start date" }, 400);
			}
			// As the live API (checked 12 Dec 2026): "active" at once, first
			// charge on the start date, nothing paid yet.
			const row = {
				planId: plan.id,
				subscription_code: `SUB_${subscriptions.length + 1}fake`,
				email_token: `token${subscriptions.length + 1}fake`,
				status: "active",
				amount: plan.body.amount as number,
				next_payment_date: start.toISOString(),
				createdAt: new Date().toISOString(),
				payments_count: 0,
				plan: {
					plan_code: String(body.plan),
					interval: String(plan.body.interval),
					currency: String(plan.body.currency),
				},
			};
			subscriptions.push(row);
			return json({
				status: true,
				message: "Subscription successfully created",
				data: { ...row, plan: plan.id },
			});
		}
		if (pathname === "/subscription/disable" || pathname === "/subscription/enable") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			const action = pathname.endsWith("disable") ? "disable" : "enable";
			subscriptionCalls.push({ action, code: body.code, token: body.token });
			const row = subscriptions.find(
				(r) => r.subscription_code === body.code && r.email_token === body.token,
			);
			if (!row) return json({ status: false, message: "Subscription not found" }, 404);
			if (action === "disable" && row.status !== "active") {
				return json(
					{ status: false, message: "Subscription with code not found or already inactive" },
					400,
				);
			}
			row.status = action === "disable" ? "non-renewing" : "active";
			return json({ status: true, message: `Subscription ${action}d successfully` });
		}
		if (pathname === "/transaction/initialize") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			lastInit = body;
			if (options.refusedCurrencies?.includes(String(body.currency))) {
				return json(
					{
						status: false,
						message: "Currency not supported by merchant",
						code: "unsupported_currency",
					},
					403,
				);
			}
			const reference = String(body.reference);
			if (!/^[A-Za-z0-9.=-]+$/.test(reference)) {
				return json({ status: false, message: "Invalid transaction reference" }, 400);
			}
			if (!Number.isInteger(body.amount)) {
				return json({ status: false, message: "Amount must be an integer in subunits" }, 400);
			}
			const planCode = typeof body.plan === "string" ? body.plan : undefined;
			const plan = planCode ? plans.get(planCode) : undefined;
			if (planCode && !plan) return json({ status: false, message: "Plan not found" }, 400);
			transactions.set(reference, {
				id: nextId++,
				amount: options.chargedAmount ?? (body.amount as number),
				currency: String(body.currency),
				...(planCode ? { plan: planCode } : {}),
				metadata: body.metadata,
				channels: body.channels,
			});
			if (planCode && plan) {
				subscriptions.push({
					planId: plan.id,
					subscription_code: `SUB_${subscriptions.length + 1}fake`,
					email_token: `token${subscriptions.length + 1}fake`,
					status: "active",
					amount: plan.body.amount as number,
					next_payment_date: "2026-12-27T09:00:00.000Z",
					createdAt: "2026-11-27T09:00:00.000Z",
					plan: {
						plan_code: planCode,
						interval: String(plan.body.interval),
						currency: String(plan.body.currency),
					},
				});
			}
			return json({
				status: true,
				message: "Authorization URL created",
				data: {
					authorization_url: "https://checkout.paystack.com/test-access-code",
					access_code: "test-access-code",
					reference,
				},
			});
		}
		if (pathname === "/terminal" && init?.method === "GET") {
			// Paystack's live API refuses the documented `per_page` with this
			// message and takes `perPage`, as its other list endpoints do.
			if (searchParams.has("per_page")) {
				return json(
					{
						status: false,
						message: '"per_page" must be a string',
						type: "validation_error",
						code: "invalid_params",
					},
					400,
				);
			}
			return json({
				status: true,
				message: "Terminals retrieved",
				data: [{ terminal_id: "TERM_front", name: "Front till" }],
			});
		}
		if (pathname === "/customer") {
			return json({
				status: true,
				message: "Customer created",
				data: { customer_code: "CUS_fake" },
			});
		}
		if (pathname === "/paymentrequest") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			const code = `PRQ_fake${paymentRequests.size + 1}`;
			const request = {
				id: 7000 + paymentRequests.size,
				request_code: code,
				offline_reference: `46343${paymentRequests.size}`,
				amount: body.amount as number,
				currency: String(body.currency),
				metadata: body.metadata,
				description: body.description,
				status: "pending",
				paid: false,
			};
			paymentRequests.set(code, request);
			return json({ status: true, message: "Payment request created", data: request });
		}
		if (/^\/terminal\/[^/]+\/event$/.test(pathname)) {
			terminalEvents.push({ path: pathname, body: JSON.parse(String(init?.body)) });
			return json({ status: true, message: "Event sent to Terminal", data: { id: "evt" } });
		}
		if (pathname.startsWith("/paymentrequest/verify/")) {
			const request = paymentRequests.get(
				decodeURIComponent(pathname.slice("/paymentrequest/verify/".length)),
			);
			if (!request) return json({ status: false, message: "Payment request not found" }, 404);
			return json({ status: true, message: "Payment request retrieved", data: request });
		}
		if (pathname === "/split") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			const shares = body.subaccounts as Array<{ subaccount?: string; share?: number }> | undefined;
			if (
				!body.name ||
				(body.type !== "flat" && body.type !== "percentage") ||
				!body.currency ||
				!Array.isArray(shares) ||
				shares.some((s) => !s.subaccount || !Number.isInteger(s.share))
			) {
				return json({ status: false, message: "Invalid split" }, 400);
			}
			const code = `SPL_fake${splits.size + 1}`;
			splits.set(code, body);
			return json({ status: true, message: "Split created", data: { ...body, split_code: code } });
		}
		if (pathname === "/charge") {
			// A counter sale's M-PESA prompt: the money arrives later, like initialize.
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			lastCharge = body;
			const momo = body.mobile_money as { phone?: string; provider?: string } | undefined;
			if (momo?.provider !== "mpesa" || !/^\+254\d{9}$/.test(String(momo.phone))) {
				return json({ status: false, message: "Invalid mobile money details" }, 400);
			}
			if (body.split_code !== undefined && !splits.has(String(body.split_code))) {
				return json({ status: false, message: "Split not found" }, 400);
			}
			const reference = String(body.reference);
			transactions.set(reference, {
				id: nextId++,
				amount: body.amount as number,
				currency: String(body.currency),
			});
			return json({
				status: true,
				message: "Charge attempted",
				data: { reference, status: "pay_offline", display_text: "Please complete authorization" },
			});
		}
		if (pathname.startsWith("/transaction/verify/")) {
			verifyCalls++;
			if (options.verifyDelayMs) {
				await new Promise((resolve) => setTimeout(resolve, options.verifyDelayMs));
			}
			if (outagesLeft > 0) {
				outagesLeft--;
				return json({ status: false, message: "Service unavailable" }, 503);
			}
			const reference = decodeURIComponent(pathname.slice("/transaction/verify/".length));
			const tx = transactions.get(reference);
			if (!tx) return json({ status: false, message: "Transaction reference not found" }, 404);
			return json({
				status: true,
				message: "Verification successful",
				data: {
					...tx,
					status: options.verifyStatus ?? "success",
					reference,
					channel: "mobile_money",
					customer: { customer_code: "CUS_fake", email: "supporter@example.com" },
					authorization: {
						authorization_code: "AUTH_fake",
						reusable: options.reusable ?? true,
						channel: "card",
					},
				},
			});
		}
		if (pathname === "/refund" && (init?.method ?? "GET") === "GET") {
			// As the live API: filtering by a reference instead of the numeric
			// transaction id silently returns nothing.
			const filter = new URL(url).searchParams.get("transaction");
			const created = refunds
				.filter((r) => String(r.transactionId) === filter)
				.map((r) => ({
					id: r.id,
					status: "pending",
					amount: r.amount,
					currency: r.currency,
					merchant_note: r.merchant_note,
					createdAt: r.createdAt,
				}));
			return json({
				status: true,
				message: "Refunds retrieved",
				data: created,
				meta: { total: created.length, page: 1, pageCount: created.length ? 1 : 0 },
			});
		}
		if (pathname === "/refund") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			const tx = transactions.get(String(body.transaction));
			if (!tx) return json({ status: false, message: "Transaction not found" }, 404);
			if (options.minimumRefund && Number(body.amount) < options.minimumRefund) {
				return json(
					{
						status: false,
						message: `The minimum amount you may send in a single refund at this time is: KES${(options.minimumRefund / 100).toFixed(2)}`,
					},
					400,
				);
			}
			const id = 887766 + refunds.length;
			refunds.push({
				...body,
				id,
				transactionId: tx.id,
				amount: body.amount ?? tx.amount,
				currency: tx.currency,
				createdAt: new Date(Date.UTC(2026, 10, 19, 2, refunds.length)).toISOString(),
			});
			if (lostRefundAnswers > 0) {
				lostRefundAnswers -= 1;
				return json({ status: false, message: "Service unavailable" }, 503);
			}
			return json({
				status: true,
				message: "Refund has been queued for processing",
				data: {
					id,
					status: "pending",
					amount: body.amount ?? tx.amount,
					currency: tx.currency,
				},
			});
		}
		return json({ status: false, message: "Not found" }, 404);
	}

	/** Paystack charging a renewal itself: a new reference on the same plan. */
	function renew(planCode: string) {
		const plan = plans.get(planCode);
		if (!plan) throw new Error(`No plan ${planCode}`);
		const reference = `renewal${transactions.size + 1}x`;
		const tx = {
			id: nextId++,
			amount: plan.body.amount as number,
			currency: String(plan.body.currency),
			plan: planCode,
		};
		transactions.set(reference, tx);
		return { reference, ...tx };
	}

	return {
		fetch,
		transactions,
		refunds,
		plans,
		subscriptions,
		subscriptionCalls,
		subscriptionCreates,
		renew,
		getRequests: () => requests,
		getLastInit: () => lastInit,
		getLastCharge: () => lastCharge,
		paymentRequests,
		terminalEvents,
		splits,
		getVerifyCalls: () => verifyCalls,
	};
}

// Core's real storage config, so the stub enforces the same unique indexes
// the database does (dedup relies on them).
const CORE_STORAGE = dashcommerce().storage as Record<string, { uniqueIndexes?: string[] }>;

function makeContext(
	initialKv: Record<string, unknown>,
	fetchImpl: typeof fetch | ((url: string, init?: RequestInit) => Promise<Response>),
) {
	const kvStore = new Map<string, unknown>(Object.entries(initialKv));
	const collections = new Map<string, Map<string, unknown>>();
	const getCol = (name: string) => {
		let col = collections.get(name);
		if (!col) {
			col = new Map();
			collections.set(name, col);
		}
		return col;
	};

	const storage = new Proxy(
		{},
		{
			get(_target, prop: string) {
				const col = getCol(prop);
				return {
					async get(id: string) {
						return col.get(id) ?? null;
					},
					async put(id: string, data: unknown) {
						const row = data as Record<string, unknown>;
						for (const field of CORE_STORAGE[prop]?.uniqueIndexes ?? []) {
							if (row[field] === undefined || row[field] === null) continue;
							for (const [otherId, other] of col) {
								if (otherId !== id && (other as Record<string, unknown>)[field] === row[field]) {
									throw new Error(`UNIQUE constraint failed: ${prop}.${field}`);
								}
							}
						}
						col.set(id, data);
					},
					async putMany(items: Array<{ id: string; data: unknown }>) {
						for (const item of items) col.set(item.id, item.data);
					},
					async delete(id: string) {
						col.delete(id);
					},
					async query(opts?: { where?: Record<string, unknown>; limit?: number }) {
						const all = Array.from(col.entries()).map(([id, data]) => ({ id, data }));
						const where = opts?.where;
						if (!where) return { items: all, hasMore: false };
						const items = all.filter((item) => {
							const d = item.data as Record<string, unknown>;
							return Object.entries(where).every(([k, v]) => d[k] === v);
						});
						return { items, hasMore: false };
					},
					async count() {
						return col.size;
					},
				};
			},
		},
	);

	const products = new Map([
		[
			"prod_ticket",
			{
				id: "prod_ticket",
				status: "published",
				data: {
					title: "Matchday ticket",
					type: "simple",
					prices: { KES: { amount: 150000 }, NGN: { amount: 500000 } },
					is_virtual: true,
					manage_stock: false,
				},
			},
		],
		[
			// A vendor's product, for counter sales that split the payment.
			"prod_vendor_scarf",
			{
				id: "prod_vendor_scarf",
				status: "published",
				data: {
					title: "Vendor scarf",
					type: "simple",
					prices: { KES: { amount: 200000 } },
					is_virtual: true,
					manage_stock: false,
					vendor_id: "v1",
				},
			},
		],
	]);

	const ctx = {
		kv: {
			async get<T>(key: string): Promise<T | null> {
				return (kvStore.get(key) as T) ?? null;
			},
			async set(key: string, value: unknown) {
				kvStore.set(key, value);
			},
			async delete(key: string) {
				kvStore.delete(key);
			},
		},
		storage,
		content: {
			/** `<productId>:<vendorId>` is that product as sold by that vendor. */
			async get(collection: string, id: string) {
				if (collection !== "products") return null;
				const [base, vendorId] = id.split(":");
				const product = products.get(base ?? id);
				if (!product || !vendorId) return product ?? null;
				return { ...product, id, data: { ...product.data, vendor_id: vendorId } };
			},
		},
		http: { fetch: fetchImpl },
		site: { url: "https://test.dashcommerce.dev" },
		log: { debug() {}, info() {}, warn() {}, error() {} },
	} as unknown as import("emdash").PluginContext;

	return { ctx, getCol };
}

function ticketCart(sessionId: string): CartState {
	const kes = (amount: number) => ({ amount, currency: "KES" });
	const address = { line1: "Ngong Road", city: "Nairobi", country: "KE" };
	return {
		sessionId,
		currency: "KES",
		customerEmail: "supporter@example.com",
		billingAddress: address,
		shippingAddress: address,
		items: [
			{
				lineId: "line_1",
				productId: "prod_ticket",
				quantity: 1,
				title: "Matchday ticket",
				isDigital: true,
				unitPrice: kes(150000),
				lineSubtotal: kes(150000),
			},
		],
		coupons: [],
		taxLines: [],
		subtotal: kes(150000),
		discountTotal: kes(0),
		shippingTotal: kes(0),
		taxTotal: kes(0),
		total: kes(150000),
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	} as unknown as CartState;
}

const paystackSettings = {
	"settings:paymentProvider": "paystack",
	"settings:paystackSecretKey": SECRET_KEY,
	// Paystack signs webhooks with the secret key; core reads the signing
	// secret from this key, so a merchant stores the secret key here too.
	"settings:paystackWebhookSecret": SECRET_KEY,
};

async function startCheckout(
	ctx: import("emdash").PluginContext,
	sessionId: string,
	options: { keepCart?: boolean } = {},
) {
	if (!options.keepCart) await ctx.kv.set(`cart:${sessionId}`, ticketCart(sessionId));
	const request = new Request("http://test/checkout/create-session", {
		method: "POST",
		headers: { "Content-Type": "application/json", Cookie: `dashcommerce_sid=${sessionId}` },
		body: JSON.stringify({ customerEmail: "supporter@example.com" }),
	});
	const routeCtx = {
		...ctx,
		request,
		input: { customerEmail: "supporter@example.com" },
	} as unknown as import("emdash").RouteContext;
	return (await sandbox.routes["checkout/create-session"].handler(routeCtx, ctx)) as Response;
}

async function deliverWebhook(
	ctx: import("emdash").PluginContext,
	payload: string,
	signature: string | Record<string, string>,
	url = "http://test/checkout/webhook",
) {
	const request = new Request(url, {
		method: "POST",
		headers: typeof signature === "string" ? { "x-paystack-signature": signature } : signature,
		body: payload,
	});
	const routeCtx = { ...ctx, request } as unknown as import("emdash").RouteContext;
	try {
		return (await sandbox.routes["checkout/webhook"].handler(routeCtx, ctx)) as Response;
	} catch (err) {
		// EmDash turns a thrown route error into a 500.
		return json({ error: err instanceof Error ? err.message : String(err) }, 500);
	}
}

function chargeSuccess(reference: string, orderDraftId: string, id: number, amount = 150000) {
	return JSON.stringify({
		event: "charge.success",
		data: {
			id,
			reference,
			amount,
			currency: "KES",
			status: "success",
			customer: { email: "supporter@example.com", first_name: "Aidi", last_name: "Onyango" },
			channel: "mobile_money",
			metadata: { orderDraftId },
		},
	});
}

describe("@dashcommerce/paystack through core", () => {
	it("registers on import and resolves as the configured provider", async () => {
		expect(getPaymentProvider("paystack")).toBe(paystackPaymentProvider);
		const { ctx } = makeContext({ "settings:paymentProvider": "paystack" }, fakePaystack().fetch);
		expect((await resolveProvider(ctx.kv)).id).toBe("paystack");
	});

	it("registering again is a no-op, but a different provider under the same id fails loudly", () => {
		expect(() => registerPaystackProvider()).not.toThrow();
		expect(() =>
			registerPaymentProvider({ ...paystackPaymentProvider, label: "Impostor" }),
		).toThrow(/already registered/);
		expect(getPaymentProvider("paystack")).toBe(paystackPaymentProvider);
	});

	it("runs checkout → signed webhook → verified order, and ignores a replay", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);

		const initRes = await startCheckout(ctx, "sess_paystack_1");
		expect(initRes.status).toBe(200);
		const { url, orderDraftId } = (await initRes.json()) as { url: string; orderDraftId: string };
		expect(url).toBe("https://checkout.paystack.com/test-access-code");

		const reference = String(paystack.getLastInit()?.reference);
		expect(reference).toBe(`dc-${orderDraftId}`);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");

		const payload = chargeSuccess(reference, orderDraftId, tx.id);
		const signature = await sign(SECRET_KEY, payload);
		const webhookRes = await deliverWebhook(ctx, payload, signature);
		expect(webhookRes.status).toBe(200);

		const orders = getCol("orders");
		expect(orders.size).toBe(1);
		const order = Array.from(orders.values())[0] as Order;
		expect(order.providerId).toBe("paystack");
		expect(order.paymentReference).toBe(reference);
		expect(order.checkoutReference).toBe(reference);
		expect(order.total.amount).toBe(150000);
		expect(order.total.currency).toBe("KES");
		expect(order.paymentStatus).toBe("paid");

		const replay = await deliverWebhook(ctx, payload, signature);
		expect(replay.status).toBe(200);
		expect(((await replay.json()) as { duplicate?: boolean }).duplicate).toBe(true);
		expect(orders.size).toBe(1);
	});

	it("tells the customer when the Paystack account refuses the cart's currency", async () => {
		const paystack = fakePaystack({ refusedCurrencies: ["KES"] });
		const { ctx } = makeContext(paystackSettings, paystack.fetch);
		const res = await startCheckout(ctx, "sess_paystack_currency");
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error?: string; code?: string; currency?: string };
		expect(body.code).toBe("currency_not_supported");
		expect(body.currency).toBe("KES");
		expect(body.error).toBe(
			"This shop can't take payments in KES right now. Choose another currency, or contact the shop.",
		);
	});

	it("creates no order for a signed event whose reference Paystack does not know", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_2");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };

		const payload = chargeSuccess("dc-not-a-real-transaction", orderDraftId, 1);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).not.toBe(200);
		expect(getCol("orders").size).toBe(0);
	});

	it("rejects a webhook signed with the wrong key before any side effect", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_3");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);

		const payload = chargeSuccess(reference, orderDraftId, 1);
		const res = await deliverWebhook(ctx, payload, await sign("sk_test_wrong_key", payload));
		expect(res.status).toBe(400);
		expect(getCol("orders").size).toBe(0);
	});

	it("holds the order when Paystack confirms a different amount than the cart", async () => {
		// The payload claims the full amount; Paystack's own record says less.
		const paystack = fakePaystack({ chargedAmount: 100 });
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_4");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");

		const payload = chargeSuccess(reference, orderDraftId, tx.id, 150000);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);

		// Core trusts Paystack's verified record over the webhook body and
		// puts the order on hold for an operator to review.
		const order = Array.from(getCol("orders").values())[0] as Order & {
			metadata?: Record<string, unknown>;
		};
		expect(order).toBeDefined();
		expect(order.status).toBe("on-hold");
		expect(order.metadata?.paymentAmountMismatch).toBe(true);
		expect(order.metadata?.receivedAmount).toBe(100);
	});
	it("creates the order when Paystack's retry follows a failed first delivery", async () => {
		// Paystack is briefly down when core confirms the first delivery, so
		// core answers 500. Paystack's retry must still produce the order.
		const paystack = fakePaystack({ verifyOutages: 1 });
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_5");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");

		const payload = chargeSuccess(reference, orderDraftId, tx.id);
		const signature = await sign(SECRET_KEY, payload);

		const first = await deliverWebhook(ctx, payload, signature);
		expect(first.status).toBe(500);
		expect(getCol("orders").size).toBe(0);

		const retry = await deliverWebhook(ctx, payload, signature);
		expect(retry.status).toBe(200);
		expect(getCol("orders").size).toBe(1);
	});

	it("creates no order when Paystack reports the transaction as not successful", async () => {
		const paystack = fakePaystack({ verifyStatus: "abandoned" });
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_6");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");

		const payload = chargeSuccess(reference, orderDraftId, tx.id);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).not.toBe(200);
		expect(getCol("orders").size).toBe(0);
	});

	it("finds the draft from the reference when Paystack returns no metadata", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_7");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");

		const event = JSON.parse(chargeSuccess(reference, orderDraftId, tx.id));
		const { metadata: _omitted, ...data } = event.data;
		const payload = JSON.stringify({ ...event, data });
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);
		expect(getCol("orders").size).toBe(1);
	});

	it("takes a cart coupon: Paystack charges the discounted total and the order keeps the discount", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const now = new Date().toISOString();
		getCol("coupons").set("coupon_matchday", {
			code: "MATCHDAY10",
			discountType: "percent_cart",
			discountValue: 10,
			status: "active",
			excludeSaleItems: false,
			usageCount: 0,
			individualUse: false,
			createdAt: now,
			updatedAt: now,
		});

		const sessionId = "sess_paystack_coupon";
		await ctx.kv.set(`cart:${sessionId}`, ticketCart(sessionId));
		const applyCtx = {
			...ctx,
			request: new Request("http://test/cart/coupon", {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: `dashcommerce_sid=${sessionId}` },
			}),
			input: { code: "matchday10" },
		} as unknown as import("emdash").RouteContext;
		const applied = (await sandbox.routes["cart/coupon"].handler(applyCtx, ctx)) as Response;
		expect(applied.status).toBe(200);

		// Before Paystack declared coupons, this answered 409 "does not support: coupons".
		const initRes = await startCheckout(ctx, sessionId, { keepCart: true });
		expect(initRes.status).toBe(200);
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		expect(paystack.getLastInit()?.amount).toBe(135000);

		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const payload = chargeSuccess(reference, orderDraftId, tx.id, 135000);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);

		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.total.amount).toBe(135000);
		expect(order.discountTotal.amount).toBe(15000);
		expect(order.status).not.toBe("on-hold");
	});

	it("sends Paystack a callback URL without Stripe's session placeholder", async () => {
		const paystack = fakePaystack();
		const { ctx } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_8");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };

		const callback = new URL(String(paystack.getLastInit()?.callback_url));
		expect(callback.pathname).toBe(`/thank-you/${orderDraftId}`);
		expect(callback.search).toBe("");
		expect(String(paystack.getLastInit()?.callback_url)).not.toContain("CHECKOUT_SESSION_ID");
	});

	it("charges the cart total in subunits and refunds the order's payment", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_9");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		expect(paystack.getLastInit()?.amount).toBe(150000);
		expect(paystack.getLastInit()?.currency).toBe("KES");

		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const payload = chargeSuccess(reference, orderDraftId, tx.id);
		await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		const order = Array.from(getCol("orders").values())[0] as Order;

		const refund = await paystackPaymentProvider.refund(
			{ http: ctx.http, log: ctx.log },
			{
				refundRequestId: "refund-req-1",
				paymentReference: order.paymentReference ?? "",
				amount: 50000,
				currency: "KES",
			},
			{ secretKey: SECRET_KEY },
		);
		expect(paystack.refunds).toHaveLength(1);
		expect(paystack.refunds[0]?.transaction).toBe(reference);
		expect(paystack.refunds[0]?.amount).toBe(50000);
		expect(refund.status).toBe("pending");

		// A retry with the same request id (say the first response timed out)
		// returns the first refund; Paystack itself would accept a second one.
		const retry = await paystackPaymentProvider.refund(
			{ http: ctx.http, log: ctx.log },
			{
				refundRequestId: "refund-req-1",
				paymentReference: order.paymentReference ?? "",
				amount: 50000,
				currency: "KES",
			},
			{ secretKey: SECRET_KEY },
		);
		expect(paystack.refunds).toHaveLength(1);
		expect(retry.providerRefundId).toBe(refund.providerRefundId);

		// A different request for the same amount is a new, legitimate refund.
		await paystackPaymentProvider.refund(
			{ http: ctx.http, log: ctx.log },
			{
				refundRequestId: "refund-req-2",
				paymentReference: order.paymentReference ?? "",
				amount: 50000,
				currency: "KES",
			},
			{ secretKey: SECRET_KEY },
		);
		expect(paystack.refunds).toHaveLength(2);
	});
});

describe("admin refunds: refused or unconfirmed", () => {
	async function paidOrder(options: FakePaystackOptions, session: string) {
		const paystack = fakePaystack(options);
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, session);
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const charge = chargeSuccess(reference, orderDraftId, tx.id);
		await deliverWebhook(ctx, charge, await sign(SECRET_KEY, charge));
		const order = Array.from(getCol("orders").values())[0] as Order;
		const route = async (name: "admin/orders/refund" | "admin/orders/item", input?: unknown) => {
			const res = (await sandbox.routes[name].handler(
				{
					request: new Request(`http://test/${name}?id=${order.id}`, {
						method: input ? "POST" : "GET",
					}),
					input,
					user: ADMIN_USER,
				} as unknown as import("emdash").RouteContext,
				ctx,
			)) as Response;
			return { status: res.status, body: (await res.json()) as Record<string, unknown> };
		};
		return { paystack, getCol, route };
	}

	it("answers 422 with Paystack's reason when it refuses the refund", async () => {
		const { paystack, getCol, route } = await paidOrder({ minimumRefund: 500 }, "sess_refund_min");
		const res = await route("admin/orders/refund", {
			amount: 100,
			currency: "KES",
			refundRequestId: "refund:min",
		});
		expect(res.status).toBe(422);
		expect(res.body.error).toEqual({
			code: "REFUND_REFUSED",
			message: "The minimum amount you may send in a single refund at this time is: KES5.00",
		});
		expect(paystack.refunds).toHaveLength(0);
		expect(getCol("refunds").size).toBe(0);
		expect((await route("admin/orders/item")).body.unconfirmedRefund).toBeNull();
	});

	it("holds the order after a lost answer and records the refund once on retry", async () => {
		const { paystack, getCol, route } = await paidOrder(
			{ lostRefundAnswers: 1 },
			"sess_refund_lost",
		);
		const input = { amount: 50000, currency: "KES", refundRequestId: "refund:lost" };

		const first = await route("admin/orders/refund", input);
		expect(first.status).toBe(409);
		expect(first.body.error).toMatchObject({
			code: "REFUND_UNCONFIRMED",
			refundRequestId: "refund:lost",
		});
		expect(paystack.refunds).toHaveLength(1);
		expect((await route("admin/orders/item")).body.unconfirmedRefund).toMatchObject({
			refundRequestId: "refund:lost",
			amount: 50000,
		});

		// A fresh attempt (say after a reload) is held back: no second refund at Paystack.
		const fresh = await route("admin/orders/refund", { ...input, refundRequestId: "refund:fresh" });
		expect(fresh.status).toBe(409);
		expect(paystack.refunds).toHaveLength(1);

		// "Check refund status" finds the refund Paystack made and records it.
		const retry = await route("admin/orders/refund", input);
		expect(retry.status).toBe(200);
		expect(paystack.refunds).toHaveLength(1);
		expect(getCol("refunds").size).toBe(1);
		expect((await route("admin/orders/item")).body.unconfirmedRefund).toBeNull();
	});
});

// ── With core enablement ────────────────────────────────────────────────────

const WHSEC = "whsec_1234567890abcdef";

async function paystackSignatureHeader(payload: string, t = Math.floor(Date.now() / 1000)) {
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(WHSEC),
		{ name: "HMAC", hash: "SHA-512" },
		false,
		["sign"],
	);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
	return `t=${t},v1=whk_test:${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A paid Paystack order with one KES 500 refund still pending at Paystack. */
async function paidOrderWithPendingRefund(session: string) {
	const paystack = fakePaystack();
	const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
	const initRes = await startCheckout(ctx, session);
	const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
	const reference = String(paystack.getLastInit()?.reference);
	const tx = paystack.transactions.get(reference);
	if (!tx) throw new Error("initialize did not register a transaction");
	const charge = chargeSuccess(reference, orderDraftId, tx.id);
	await deliverWebhook(ctx, charge, await sign(SECRET_KEY, charge));
	const order = Array.from(getCol("orders").values())[0] as Order;

	// Create the refund through the admin route, as a merchant would.
	const refundRes = (await sandbox.routes["admin/orders/refund"].handler(
		{
			request: new Request(`http://test/admin/orders/refund?id=${order.id}`, { method: "POST" }),
			input: { amount: 50000, currency: "KES" },
			user: ADMIN_USER,
		} as unknown as import("emdash").RouteContext,
		ctx,
	)) as Response;
	expect(refundRes.status).toBe(200);
	const refundRow = Array.from(getCol("refunds").values())[0] as { status: string };
	expect(refundRow.status).toBe("pending");
	const refundId = Number(paystack.refunds[0]?.id);
	return { ctx, getCol, reference, refundId, order };
}

describe("@dashcommerce/paystack with core enablement", () => {
	it("saves a restricted key and a whsec_ secret through the settings API", async () => {
		const { ctx } = makeContext({}, fakePaystack().fetch);
		const routeCtx = {
			request: new Request("http://test/admin/settings", { method: "POST" }),
			input: {
				paymentProvider: "paystack",
				paystackSecretKey: "rk_test_1234567890abcdef",
				paystackWebhookSecret: WHSEC,
			},
			user: ADMIN_USER,
		} as unknown as import("emdash").RouteContext;
		const res = (await sandbox.routes["admin/settings"].handler(routeCtx, ctx)) as Response;
		expect(res.status).toBe(200);
		expect(await ctx.kv.get("settings:paystackSecretKey")).toBe("rk_test_1234567890abcdef");

		const bad = (await sandbox.routes["admin/settings"].handler(
			{
				request: new Request("http://test/admin/settings", { method: "POST" }),
				input: { paystackSecretKey: "pk_test_public_key" },
				user: ADMIN_USER,
			} as unknown as import("emdash").RouteContext,
			ctx,
		)) as Response;
		expect(bad.status).toBe(400);
	});

	it("creates the order from a Paystack-Signature webhook verified with the whsec_ secret", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(
			{ ...paystackSettings, "settings:paystackWebhookSecret": WHSEC },
			paystack.fetch,
		);
		const initRes = await startCheckout(ctx, "sess_paystack_v2");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const payload = chargeSuccess(reference, orderDraftId, tx.id);

		const res = await deliverWebhook(ctx, payload, {
			"Paystack-Signature": await paystackSignatureHeader(payload),
		});
		expect(res.status).toBe(200);
		expect(getCol("orders").size).toBe(1);
	});

	it("verifies whichever header matches the configured secret when Paystack sends both", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_both");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const payload = chargeSuccess(reference, orderDraftId, tx.id);

		// The merchant still has the sk_ key as webhook secret (legacy header).
		const res = await deliverWebhook(ctx, payload, {
			"Paystack-Signature": await paystackSignatureHeader(payload),
			"x-paystack-signature": await sign(SECRET_KEY, payload),
		});
		expect(res.status).toBe(200);
		expect(getCol("orders").size).toBe(1);
	});

	it("rejects a replayed Paystack-Signature older than five minutes", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(
			{ ...paystackSettings, "settings:paystackWebhookSecret": WHSEC },
			paystack.fetch,
		);
		const initRes = await startCheckout(ctx, "sess_paystack_old");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const payload = chargeSuccess(reference, orderDraftId, tx.id);

		const res = await deliverWebhook(ctx, payload, {
			"Paystack-Signature": await paystackSignatureHeader(
				payload,
				Math.floor(Date.now() / 1000) - 301,
			),
		});
		expect(res.status).toBe(400);
		expect(getCol("orders").size).toBe(0);
	});

	it("moves a refund to succeeded when Paystack reports refund.processed", async () => {
		const { ctx, getCol, reference, refundId } = await paidOrderWithPendingRefund(
			"sess_paystack_refund_evt",
		);

		const event = JSON.stringify({
			event: "refund.processed",
			data: {
				id: refundId,
				status: "processed",
				transaction_reference: reference,
				amount: 50000,
				currency: "KES",
			},
		});
		const res = await deliverWebhook(ctx, event, await sign(SECRET_KEY, event));
		expect(res.status).toBe(200);
		expect((Array.from(getCol("refunds").values())[0] as { status: string }).status).toBe(
			"succeeded",
		);
	});

	it("reverses a failed refund once when Paystack delivers refund.failed twice at the same time", async () => {
		const { ctx, getCol, reference, refundId, order } = await paidOrderWithPendingRefund(
			"sess_paystack_refund_failed_twice",
		);
		expect((getCol("orders").get(order.id) as Order).refundedTotal.amount).toBe(50000);

		const event = JSON.stringify({
			event: "refund.failed",
			data: { id: String(refundId), status: "failed", transaction_reference: reference },
		});
		const signature = await sign(SECRET_KEY, event);
		const responses = await Promise.all([
			deliverWebhook(ctx, event, signature),
			deliverWebhook(ctx, event, signature),
		]);
		const bodies = (await Promise.all(responses.map((r) => r.json()))) as Array<{
			duplicate?: boolean;
			refund?: string;
		}>;
		expect(responses.map((r) => r.status)).toEqual([200, 200]);
		// One delivery runs the handler; core's event dedup skips the other.
		expect(bodies.filter((b) => b.duplicate === true)).toHaveLength(1);
		expect(bodies.filter((b) => b.refund === "updated")).toHaveLength(1);

		const refund = Array.from(getCol("refunds").values())[0] as { status: string };
		expect(refund.status).toBe("failed");
		const after = getCol("orders").get(order.id) as Order;
		expect(after.refundedTotal.amount).toBe(0);
		expect(after.paymentStatus).toBe("paid");
	});

	it("runs refund.failed after refund.pending for the same refund", async () => {
		const { ctx, getCol, reference, refundId, order } = await paidOrderWithPendingRefund(
			"sess_paystack_refund_pending_then_failed",
		);

		const deliver = async (event: string, status: string) => {
			const body = JSON.stringify({
				event,
				data: { id: String(refundId), status, transaction_reference: reference },
			});
			const res = await deliverWebhook(ctx, body, await sign(SECRET_KEY, body));
			expect(res.status).toBe(200);
			return (await res.json()) as { duplicate?: boolean; refund?: string };
		};

		// Each status has its own event id, so the earlier pending event does
		// not make core skip the failure as a duplicate.
		expect(await deliver("refund.pending", "pending")).toMatchObject({ refund: "unchanged" });
		const failed = await deliver("refund.failed", "failed");
		expect(failed.duplicate).toBeUndefined();
		expect(failed.refund).toBe("updated");
		expect((getCol("orders").get(order.id) as Order).refundedTotal.amount).toBe(0);
	});

	it("runs overlapping charge.success deliveries once", async () => {
		// A slow verify keeps the first delivery in flight while the second arrives.
		const paystack = fakePaystack({ verifyDelayMs: 20 });
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const initRes = await startCheckout(ctx, "sess_paystack_overlap");
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");

		const payload = chargeSuccess(reference, orderDraftId, tx.id);
		const signature = await sign(SECRET_KEY, payload);
		const responses = await Promise.all([
			deliverWebhook(ctx, payload, signature),
			deliverWebhook(ctx, payload, signature),
		]);
		const bodies = (await Promise.all(responses.map((r) => r.json()))) as Array<{
			duplicate?: boolean;
		}>;
		expect(responses.map((r) => r.status)).toEqual([200, 200]);
		expect(bodies.filter((b) => b.duplicate === true)).toHaveLength(1);
		expect(getCol("orders").size).toBe(1);
		// Only one delivery got as far as confirming with Paystack.
		expect(paystack.getVerifyCalls()).toBe(1);
	});
});

describe("@dashcommerce/paystack multi-vendor through core", () => {
	function vendorWithPaystack(id: string) {
		return {
			id,
			stripeAccountId: "",
			name: `Vendor ${id}`,
			email: `${id}@example.com`,
			onboardingStatus: "active",
			platformFeePercent: 0,
			detailsSubmitted: false,
			chargesEnabled: false,
			payoutsEnabled: false,
			paymentAccounts: {
				paystack: {
					accountReference: `ACCT_${id}`,
					status: "active",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			},
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		};
	}

	/** Two vendors' tickets and one of the shop's own, KES 1,500 each. */
	function vendorCart(sessionId: string): CartState {
		const cart = ticketCart(sessionId) as unknown as {
			items: Array<Record<string, unknown>>;
			subtotal: { amount: number; currency: string };
			total: { amount: number; currency: string };
		};
		const base = cart.items[0] as Record<string, unknown>;
		cart.items = [
			{ ...base, lineId: "l1", productId: `${base.productId}:v1`, vendorId: "v1" },
			{ ...base, lineId: "l2", productId: `${base.productId}:v2`, vendorId: "v2" },
			{ ...base, lineId: "l3" },
		];
		cart.subtotal = { amount: 450000, currency: "KES" };
		cart.total = { amount: 450000, currency: "KES" };
		return cart as unknown as CartState;
	}

	it("splits the payment between vendors' subaccounts and records what Paystack paid each", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(
			{ ...paystackSettings, "settings:connectPlatformFeePercent": 10 },
			paystack.fetch,
		);
		getCol("vendors").set("v1", vendorWithPaystack("v1"));
		getCol("vendors").set("v2", vendorWithPaystack("v2"));

		const sessionId = "sess_paystack_split";
		await ctx.kv.set(`cart:${sessionId}`, vendorCart(sessionId));
		const initRes = await startCheckout(ctx, sessionId, { keepCart: true });
		expect(initRes.status).toBe(200);
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };

		// Each vendor gets KES 1,500 less the 10% platform fee; the shop keeps
		// its own ticket, both fees, and pays Paystack's fee.
		expect(paystack.getLastInit()?.split).toEqual({
			type: "flat",
			bearer_type: "account",
			subaccounts: [
				{ subaccount: "ACCT_v1", share: 135000 },
				{ subaccount: "ACCT_v2", share: 135000 },
			],
		});

		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const charge = JSON.parse(chargeSuccess(reference, orderDraftId, tx.id, 450000)) as {
			data: Record<string, unknown>;
		};
		charge.data.split = {
			split_code: "SPL_dynamic",
			shares: {
				paystack: 6750,
				integration: 173250,
				subaccounts: [
					{ amount: 135000, subaccount_code: "ACCT_v1" },
					{ amount: 135000, subaccount_code: "ACCT_v2" },
				],
			},
		};
		const payload = JSON.stringify(charge);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);

		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.total.amount).toBe(450000);
		expect(order.providerSplits).toMatchObject({
			providerId: "paystack",
			allocations: [
				{
					vendorId: "v1",
					accountReference: "ACCT_v1",
					amount: { amount: 135000, currency: "KES" },
				},
				{
					vendorId: "v2",
					accountReference: "ACCT_v2",
					amount: { amount: 135000, currency: "KES" },
				},
			],
			platformRemainder: { amount: 173250, currency: "KES" },
			providerFee: { amount: 6750, currency: "KES" },
		});
	});
});

describe("@dashcommerce/paystack subscriptions through core", () => {
	/** The ticket product sold monthly, KES 1,500 a month. */
	function membershipCart(
		sessionId: string,
		config: Record<string, unknown> = { interval: "month", intervalCount: 1 },
	): CartState {
		const cart = ticketCart(sessionId) as unknown as { items: Array<Record<string, unknown>> };
		cart.items = cart.items.map((item) => ({
			...item,
			subscriptionConfig: config,
		}));
		return cart as unknown as CartState;
	}

	async function startSubscription(sessionId: string, config?: Record<string, unknown>) {
		const paystack = fakePaystack();
		const harness = makeContext(paystackSettings, paystack.fetch);
		await harness.ctx.kv.set(`cart:${sessionId}`, membershipCart(sessionId, config));
		let res: Response;
		try {
			res = await startCheckout(harness.ctx, sessionId, { keepCart: true });
		} catch (err) {
			// EmDash turns a thrown route error into a 500.
			res = json({ error: err instanceof Error ? err.message : String(err) }, 500);
		}
		return { paystack, ...harness, res };
	}

	/** Checkout, then Paystack's charge.success for the first payment. */
	async function subscribed(sessionId: string) {
		const started = await startSubscription(sessionId);
		const { paystack, ctx } = started;
		expect(started.res.status).toBe(200);
		const { orderDraftId } = (await started.res.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const planCode = String(paystack.getLastInit()?.plan);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const charge = JSON.parse(chargeSuccess(reference, orderDraftId, tx.id)) as {
			data: Record<string, unknown>;
		};
		charge.data.plan = { plan_code: planCode, interval: "monthly", currency: "KES" };
		const payload = JSON.stringify(charge);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);
		return { ...started, planCode };
	}

	async function deliverSigned(ctx: import("emdash").PluginContext, event: unknown) {
		const payload = JSON.stringify(event);
		return deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
	}

	it("creates a plan for the cart and initialises the payment with it", async () => {
		const { paystack, res } = await startSubscription("sess_sub_plan");
		expect(res.status).toBe(200);
		expect(paystack.plans.size).toBe(1);
		const [code, plan] = Array.from(paystack.plans.entries())[0] ?? [];
		expect(plan?.body).toMatchObject({
			name: "Matchday ticket",
			amount: 150000,
			interval: "monthly",
			currency: "KES",
		});
		expect(paystack.getLastInit()?.plan).toBe(code);
		expect(paystack.getLastInit()?.amount).toBe(150000);
	});

	it("records the first plan charge as one order and one active subscription", async () => {
		const { getCol, planCode } = await subscribed("sess_sub_first");
		expect(getCol("orders").size).toBe(1);
		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.providerId).toBe("paystack");
		expect(getCol("subscriptions").size).toBe(1);
		const sub = Array.from(getCol("subscriptions").values())[0] as Record<string, unknown>;
		expect(sub).toMatchObject({
			providerId: "paystack",
			providerSubscriptionId: planCode,
			customerId: order.customerId,
			status: "active",
			interval: "month",
			intervalCount: 1,
			cancelAtPeriodEnd: false,
			// What each renewal charges: the plan amount.
			renewalAmount: { currency: "KES", amount: 150000 },
		});
		expect(order.subscriptionIds).toEqual([sub.id as string]);
		expect(getCol("subscription_invoices").size).toBe(0);
	});

	it("records a renewal as a paid invoice and extends the period, with no second order", async () => {
		const { paystack, ctx, getCol, planCode } = await subscribed("sess_sub_renew");
		const before = Array.from(getCol("subscriptions").values())[0] as {
			currentPeriodEnd: string;
		};

		// Paystack's renewal: its own reference, no DashCommerce metadata.
		const renewal = paystack.renew(planCode);
		const res = await deliverSigned(ctx, {
			event: "charge.success",
			data: {
				id: renewal.id,
				reference: renewal.reference,
				amount: renewal.amount,
				currency: "KES",
				status: "success",
				customer: { email: "supporter@example.com" },
				channel: "card",
				plan: { plan_code: planCode, interval: "monthly", currency: "KES" },
			},
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ renewal: true });

		expect(getCol("orders").size).toBe(1);
		const invoice = Array.from(getCol("subscription_invoices").values())[0] as Record<
			string,
			unknown
		>;
		expect(invoice).toMatchObject({
			providerId: "paystack",
			providerInvoiceId: renewal.reference,
			status: "paid",
			amount: { amount: 150000, currency: "KES" },
		});
		const after = Array.from(getCol("subscriptions").values())[0] as {
			currentPeriodStart: string;
			currentPeriodEnd: string;
		};
		expect(after.currentPeriodStart).toBe(before.currentPeriodEnd);
		expect(new Date(after.currentPeriodEnd).getTime()).toBeGreaterThan(
			new Date(before.currentPeriodEnd).getTime(),
		);
	});

	it("cancels from the admin with the subscription's code and email token, and offers no resume", async () => {
		const { paystack, ctx, getCol } = await subscribed("sess_sub_cancel");
		const sub = Array.from(getCol("subscriptions").values())[0] as { id: string };
		const paystackSub = paystack.subscriptions[0];
		if (!paystackSub) throw new Error("Paystack has no subscription");

		const action = async (name: string) =>
			(await sandbox.routes["admin/subscriptions/action"].handler(
				{
					request: new Request(
						`http://test/admin/subscriptions/action?id=${sub.id}&action=${name}`,
						{ method: "POST" },
					),
					input: {},
					user: ADMIN_USER,
				} as unknown as import("emdash").RouteContext,
				ctx,
			)) as Response;

		const cancelled = await action("cancel");
		expect(cancelled.status).toBe(200);
		expect(paystack.subscriptionCalls).toEqual([
			{ action: "disable", code: paystackSub.subscription_code, token: paystackSub.email_token },
		]);
		// Paystack has no cancel at period end: the paid period stays.
		expect(getCol("subscriptions").get(sub.id)).toMatchObject({
			status: "active",
			cancelAtPeriodEnd: true,
			currentPeriodEnd: paystackSub.next_payment_date,
		});

		// Paystack can't re-enable a disabled subscription, so core refuses
		// resume without calling Paystack.
		const resumed = await action("resume");
		expect(resumed.status).toBe(409);
		expect(paystack.subscriptionCalls).toHaveLength(1);
		expect(getCol("subscriptions").get(sub.id)).toMatchObject({ cancelAtPeriodEnd: true });
	});

	it("answers 409 with Paystack's reason when Paystack refuses to cancel", async () => {
		const { paystack, ctx, getCol } = await subscribed("sess_sub_refused");
		const sub = Array.from(getCol("subscriptions").values())[0] as { id: string };
		const paystackSub = paystack.subscriptions[0];
		if (!paystackSub) throw new Error("Paystack has no subscription");
		// Already cancelled in the Paystack dashboard: Paystack refuses a second disable.
		paystackSub.status = "non-renewing";

		const res = (await sandbox.routes["admin/subscriptions/action"].handler(
			{
				request: new Request(`http://test/admin/subscriptions/action?id=${sub.id}&action=cancel`, {
					method: "POST",
				}),
				input: {},
				user: ADMIN_USER,
			} as unknown as import("emdash").RouteContext,
			ctx,
		)) as Response;
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({
			code: "subscription_action_refused",
			error: expect.stringContaining("Paystack refused to cancel this subscription"),
		});
		expect(getCol("subscriptions").get(sub.id)).toMatchObject({ cancelAtPeriodEnd: false });
	});

	it("marks the subscription past due on invoice.payment_failed and cancelled on subscription.disable", async () => {
		const { paystack, ctx, getCol, planCode } = await subscribed("sess_sub_events");
		const sub = Array.from(getCol("subscriptions").values())[0] as { id: string };
		const code = paystack.subscriptions[0]?.subscription_code;

		const failed = await deliverSigned(ctx, {
			event: "invoice.payment_failed",
			data: {
				invoice_code: "INV_1fake",
				paid: false,
				subscription: {
					subscription_code: code,
					status: "attention",
					plan: { plan_code: planCode },
				},
			},
		});
		expect(failed.status).toBe(200);
		expect(await failed.json()).toMatchObject({ subscriptionId: sub.id });
		expect((getCol("subscriptions").get(sub.id) as { status: string }).status).toBe("past_due");

		const disabled = await deliverSigned(ctx, {
			event: "subscription.disable",
			data: { subscription_code: code, status: "cancelled", plan: { plan_code: planCode } },
		});
		expect(disabled.status).toBe(200);
		expect((getCol("subscriptions").get(sub.id) as { status: string }).status).toBe("canceled");
	});

	it("marks the subscription past due on a failed renewal that names no plan", async () => {
		// Paystack's subscription.create can arrive before the first charge.success.
		const started = await startSubscription("sess_sub_failed_noplan");
		const { paystack, ctx, getCol } = started;
		const { orderDraftId } = (await started.res.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const planCode = String(paystack.getLastInit()?.plan);
		const code = paystack.subscriptions[0]?.subscription_code;
		const created = await deliverSigned(ctx, {
			event: "subscription.create",
			data: {
				subscription_code: code,
				status: "active",
				next_payment_date: "2026-12-27T09:00:00.000Z",
				plan: { plan_code: planCode, interval: "monthly" },
			},
		});
		expect(await created.json()).toMatchObject({ orphan: true });

		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const charge = JSON.parse(chargeSuccess(reference, orderDraftId, tx.id)) as {
			data: Record<string, unknown>;
		};
		charge.data.plan = { plan_code: planCode, interval: "monthly", currency: "KES" };
		expect((await deliverSigned(ctx, charge)).status).toBe(200);
		const sub = Array.from(getCol("subscriptions").values())[0] as { id: string };

		// As Paystack's documented invoice payloads: the subscription, no plan.
		const failed = await deliverSigned(ctx, {
			event: "invoice.payment_failed",
			data: {
				invoice_code: "INV_noplan",
				paid: false,
				subscription: {
					subscription_code: code,
					email_token: paystack.subscriptions[0]?.email_token,
					status: "attention",
					next_payment_date: "2026-12-27T09:00:00.000Z",
				},
			},
		});
		expect(failed.status).toBe(200);
		expect(await failed.json()).toMatchObject({ subscriptionId: sub.id });
		expect((getCol("subscriptions").get(sub.id) as { status: string }).status).toBe("past_due");
	});

	it("skips a redelivered event but applies one with a new next payment date", async () => {
		const { paystack, ctx, getCol, planCode } = await subscribed("sess_sub_recancel");
		const sub = Array.from(getCol("subscriptions").values())[0] as { id: string };
		const code = paystack.subscriptions[0]?.subscription_code;
		const notRenew = (nextPayment: string) => ({
			event: "subscription.not_renew",
			data: {
				subscription_code: code,
				status: "non-renewing",
				next_payment_date: nextPayment,
				plan: { plan_code: planCode },
			},
		});
		const ending = () =>
			(getCol("subscriptions").get(sub.id) as { cancelAtPeriodEnd: boolean }).cancelAtPeriodEnd;

		await deliverSigned(ctx, notRenew("2026-12-27T09:00:00.000Z"));
		expect(ending()).toBe(true);
		const again = await deliverSigned(ctx, notRenew("2026-12-27T09:00:00.000Z"));
		expect(await again.json()).toMatchObject({ duplicate: true });

		// Same event, different payload: not a redelivery, so it's applied.
		const second = await deliverSigned(ctx, notRenew("2027-01-27T09:00:00.000Z"));
		expect(await second.json()).toMatchObject({ subscriptionId: sub.id });
		expect(ending()).toBe(true);
	});

	it("keeps a subscription.create that arrives before the first payment and stores its code and token", async () => {
		// As in the hand test: Paystack sent subscription.create in the same
		// second as charge.success, and it landed first.
		const started = await startSubscription("sess_sub_early_create");
		const { paystack, ctx, getCol } = started;
		const { orderDraftId } = (await started.res.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const planCode = String(paystack.getLastInit()?.plan);
		const paystackSub = paystack.subscriptions[0];
		if (!paystackSub) throw new Error("Paystack has no subscription");

		const created = await deliverSigned(ctx, {
			event: "subscription.create",
			data: {
				subscription_code: paystackSub.subscription_code,
				email_token: paystackSub.email_token,
				status: "active",
				next_payment_date: "2026-12-27T09:00:00.000Z",
				plan: { plan_code: planCode, interval: "monthly" },
			},
		});
		expect(await created.json()).toMatchObject({ orphan: true, held: true });
		expect(getCol("subscriptions").size).toBe(0);

		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const charge = JSON.parse(chargeSuccess(reference, orderDraftId, tx.id)) as {
			data: Record<string, unknown>;
		};
		charge.data.plan = { plan_code: planCode, interval: "monthly", currency: "KES" };
		expect((await deliverSigned(ctx, charge)).status).toBe(200);

		expect(getCol("subscriptions").size).toBe(1);
		const sub = Array.from(getCol("subscriptions").values())[0];
		expect(sub).toMatchObject({
			providerSubscriptionId: planCode,
			providerSubscriptionRef: paystackSub.subscription_code,
			providerSubscriptionToken: paystackSub.email_token,
			status: "active",
		});
		// Applied once, then forgotten.
		expect(await ctx.kv.get(`subscription:pending:paystack:${planCode}`)).toBeFalsy();
	});

	it("stores the code and token from a subscription.create that follows the first payment", async () => {
		const { paystack, ctx, getCol, planCode } = await subscribed("sess_sub_late_create");
		const paystackSub = paystack.subscriptions[0];
		if (!paystackSub) throw new Error("Paystack has no subscription");
		const res = await deliverSigned(ctx, {
			event: "subscription.create",
			data: {
				subscription_code: paystackSub.subscription_code,
				email_token: paystackSub.email_token,
				status: "active",
				plan: { plan_code: planCode, interval: "monthly" },
			},
		});
		const sub = Array.from(getCol("subscriptions").values())[0] as { id: string };
		expect(await res.json()).toMatchObject({ subscriptionId: sub.id });
		expect(getCol("subscriptions").get(sub.id)).toMatchObject({
			providerSubscriptionRef: paystackSub.subscription_code,
			providerSubscriptionToken: paystackSub.email_token,
		});
	});

	it("lists Paystack rows with the provider's label and end-of-period cancel, and no token", async () => {
		const { paystack, ctx, planCode } = await subscribed("sess_sub_listing");
		const paystackSub = paystack.subscriptions[0];
		await deliverSigned(ctx, {
			event: "subscription.create",
			data: {
				subscription_code: paystackSub?.subscription_code,
				email_token: paystackSub?.email_token,
				status: "active",
				plan: { plan_code: planCode, interval: "monthly" },
			},
		});
		const res = (await sandbox.routes["admin/subscriptions"].handler(
			{
				request: new Request("http://test/admin/subscriptions"),
				input: {},
				user: ADMIN_USER,
			} as unknown as import("emdash").RouteContext,
			ctx,
		)) as Response;
		expect(res.status).toBe(200);
		const { items } = (await res.json()) as { items: Array<Record<string, unknown>> };
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			providerId: "paystack",
			providerLabel: "Paystack",
			cancelOptions: ["at_period_end"],
			providerSubscriptionRef: paystackSub?.subscription_code,
		});
		expect(items[0]).not.toHaveProperty("providerSubscriptionToken");
	});

	it("creates the plan with tax included when the shop charges tax", async () => {
		// Core sends the tax line as recurring, next to the product line; it
		// must not count as a second subscription.
		const paystack = fakePaystack();
		const { ctx } = makeContext(
			{ ...paystackSettings, "settings:taxMode": "flat", "settings:flatTaxRatePercent": 16 },
			paystack.fetch,
		);
		const sessionId = "sess_sub_vat";
		// The cart as the shopper last saw it: KES 1,500 plus 16% tax.
		const cart = membershipCart(sessionId) as unknown as Record<string, unknown>;
		await ctx.kv.set(`cart:${sessionId}`, {
			...cart,
			taxLines: [{ label: "Tax", amount: { amount: 24000, currency: "KES" }, rate: 16 }],
			taxTotal: { amount: 24000, currency: "KES" },
			total: { amount: 174000, currency: "KES" },
		});
		const res = await startCheckout(ctx, sessionId, { keepCart: true });
		expect(res.status).toBe(200);
		const [, plan] = Array.from(paystack.plans.entries())[0] ?? [];
		expect(plan?.body).toMatchObject({ amount: 174000, interval: "monthly" });
		expect(paystack.getLastInit()?.amount).toBe(174000);
	});

	it("refuses an interval Paystack can't bill before calling Paystack", async () => {
		const { paystack, res } = await startSubscription("sess_sub_fortnight", {
			interval: "week",
			intervalCount: 2,
		});
		// A 409 with the reason, which the checkout page shows the shopper.
		expect(res.status).toBe(409);
		expect(((await res.json()) as { error?: string }).error).toBe(
			"This subscription can't be bought online yet: Paystack can't bill every 2 weeks. Please contact the shop.",
		);
		expect(paystack.getRequests()).toBe(0);
	});

	it("refuses a coupon on a subscription before calling Paystack", async () => {
		// Paystack charges the plan amount for the first payment too, so a
		// coupon (which discounts the first payment only) can't be honoured.
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const now = new Date().toISOString();
		getCol("coupons").set("coupon_matchday", {
			code: "MATCHDAY10",
			discountType: "percent_cart",
			discountValue: 10,
			status: "active",
			excludeSaleItems: false,
			usageCount: 0,
			individualUse: false,
			createdAt: now,
			updatedAt: now,
		});
		const sessionId = "sess_sub_coupon";
		await ctx.kv.set(`cart:${sessionId}`, membershipCart(sessionId));
		const applyCtx = {
			...ctx,
			request: new Request("http://test/cart/coupon", {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: `dashcommerce_sid=${sessionId}` },
			}),
			input: { code: "matchday10" },
		} as unknown as import("emdash").RouteContext;
		expect(((await sandbox.routes["cart/coupon"].handler(applyCtx, ctx)) as Response).status).toBe(
			200,
		);

		// A 409 with the message, which the checkout page shows the shopper.
		const res = await startCheckout(ctx, sessionId, { keepCart: true });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({
			error: "Coupons can't be used on a Paystack subscription yet. Remove the code to subscribe.",
			code: "checkout_refused",
		});
		expect(paystack.getRequests()).toBe(0);
		expect(paystack.plans.size).toBe(0);
	});
});

describe("@dashcommerce/paystack counter sales through core", () => {
	const EDITOR_USER = { ...ADMIN_USER, id: "user_editor", email: "till@example.com", role: 40 };
	const counterSettings = { ...paystackSettings, "settings:counterSalesEnabled": true };

	async function counterCall(
		ctx: import("emdash").PluginContext,
		route: string,
		opts: { method?: string; query?: string; input?: unknown } = {},
	) {
		const routeCtx = {
			...ctx,
			request: new Request(`http://test/${route}${opts.query ?? ""}`, {
				method: opts.method ?? "POST",
			}),
			input: opts.input,
			user: EDITOR_USER,
		} as unknown as import("emdash").RouteContext;
		const res = (await sandbox.routes[route].handler(routeCtx, ctx)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	it("sends an M-PESA prompt, then the signed webhook creates a counter-sale order", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(
			{ ...counterSettings, "settings:defaultCurrency": "KES" },
			paystack.fetch,
		);

		const started = await counterCall(ctx, "admin/counter/sale", {
			input: {
				lines: [{ productId: "prod_ticket", quantity: 1 }],
				method: { type: "phone", phone: "0710 000 000" },
			},
		});
		expect(started.status).toBe(200);
		const draft = String(started.body.orderDraftId);
		expect(started.body.status).toBe("pending");
		expect(paystack.getLastCharge()).toMatchObject({
			email: "till@example.com",
			amount: 150000,
			currency: "KES",
			reference: `dc-${draft}`,
			metadata: { orderDraftId: draft },
			mobile_money: { phone: "+254710000000", provider: "mpesa" },
		});

		const payload = chargeSuccess(`dc-${draft}`, draft, 55443322);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);

		const status = await counterCall(ctx, "admin/counter/status", {
			method: "GET",
			query: `?draft=${draft}`,
		});
		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(status.body).toMatchObject({ status: "paid", orderNumber: order.orderNumber });
		expect(order.channel).toBe("in_person");
		expect(order.soldBy).toBe("user_editor");
		expect(order.paymentReference).toBe(`dc-${draft}`);
	});

	it("pushes a terminal sale, then paymentrequest.success creates the order", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(counterSettings, paystack.fetch);

		const started = await counterCall(ctx, "admin/counter/sale", {
			input: {
				lines: [{ productId: "prod_ticket", quantity: 1 }],
				method: { type: "terminal", terminalId: "TERM_front" },
				currency: "NGN",
			},
		});
		expect(started.status).toBe(200);
		const draft = String(started.body.orderDraftId);
		const request = paystack.paymentRequests.get("PRQ_fake1");
		expect(request).toMatchObject({ amount: 500000, currency: "NGN" });
		expect(paystack.terminalEvents).toEqual([
			{
				path: "/terminal/TERM_front/event",
				body: {
					type: "invoice",
					action: "process",
					data: { id: request?.id, reference: request?.offline_reference },
				},
			},
		]);

		// Paid on the terminal; Paystack sends the invoice details.
		if (request) Object.assign(request, { status: "success", paid: true });
		const payload = JSON.stringify({ event: "paymentrequest.success", data: request });
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);

		const orders = Array.from(getCol("orders").values()) as Order[];
		expect(orders).toHaveLength(1);
		expect(orders[0]).toMatchObject({
			channel: "in_person",
			soldBy: "user_editor",
			paymentReference: "PRQ_fake1",
			currency: "NGN",
		});
		const status = await counterCall(ctx, "admin/counter/status", {
			method: "GET",
			query: `?draft=${draft}`,
		});
		expect(status.body).toMatchObject({ status: "paid", orderNumber: orders[0]?.orderNumber });
	});
	/** A vendor paid through a Paystack subaccount, keeping 90% of their items. */
	function vendorOnPaystack() {
		return {
			id: "v1",
			name: "Scarf maker",
			email: "scarves@example.com",
			onboardingStatus: "active",
			platformFeePercent: 10,
			detailsSubmitted: false,
			chargesEnabled: false,
			payoutsEnabled: false,
			paymentAccounts: {
				paystack: {
					accountReference: "ACCT_v1",
					status: "active",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			},
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		};
	}

	it("Pay on their phone: initializes the exact total and returns Paystack's page, then charge.success creates the order", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(counterSettings, paystack.fetch);

		// No default currency set: the shop sells in USD, where there's no
		// M-PESA prompt, so Pay on their phone comes first.
		const setup = await counterCall(ctx, "admin/counter/setup", { method: "GET" });
		expect(setup.body.methods).toEqual(["link", "terminal"]);

		const started = await counterCall(ctx, "admin/counter/sale", {
			input: {
				lines: [{ productId: "prod_ticket", quantity: 2 }],
				method: { type: "link" },
				currency: "NGN",
			},
		});
		expect(started.status).toBe(200);
		const draft = String(started.body.orderDraftId);
		expect(started.body).toMatchObject({
			status: "pending",
			method: "link",
			paymentUrl: "https://checkout.paystack.com/test-access-code",
		});
		const init = paystack.getLastInit();
		expect(init).toMatchObject({
			email: "till@example.com",
			amount: 1000000,
			currency: "NGN",
			reference: `dc-${draft}`,
			callback_url: `https://test.dashcommerce.dev/thank-you/${draft}`,
			metadata: {
				orderDraftId: draft,
				sessionId: "counter:user_editor",
				kind: "payment",
				channel: "in_person",
			},
		});
		expect(init?.split).toBeUndefined();

		const tx = paystack.transactions.get(`dc-${draft}`);
		if (!tx) throw new Error("initialize did not register a transaction");
		const charge = JSON.parse(chargeSuccess(`dc-${draft}`, draft, tx.id, 1000000)) as {
			data: Record<string, unknown>;
		};
		charge.data.currency = "NGN";
		charge.data.channel = "bank_transfer";
		const payload = JSON.stringify(charge);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);
		// Paystack retries the webhook: still one order.
		await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));

		const orders = Array.from(getCol("orders").values()) as Order[];
		expect(orders).toHaveLength(1);
		expect(orders[0]).toMatchObject({
			channel: "in_person",
			soldBy: "user_editor",
			paymentReference: `dc-${draft}`,
			currency: "NGN",
		});
		const status = await counterCall(ctx, "admin/counter/status", {
			method: "GET",
			query: `?draft=${draft}`,
		});
		expect(status.body).toMatchObject({ status: "paid", orderNumber: orders[0]?.orderNumber });
	});

	for (const currency of ["GHS", "ZAR", "USD", "KES"]) {
		it(`Pay on their phone initializes a ${currency} sale`, async () => {
			const paystack = fakePaystack();
			const { ctx } = makeContext(
				{ ...counterSettings, "settings:defaultCurrency": currency },
				paystack.fetch,
			);
			// The M-PESA prompt is for KES only; terminals take the others.
			const setup = await counterCall(ctx, "admin/counter/setup", { method: "GET" });
			expect(setup.body.methods).toEqual(
				currency === "KES" ? ["phone", "link"] : ["link", "terminal"],
			);
			const provider = paystackPaymentProvider;
			const result = await provider.startInPersonPayment?.(
				ctx as never,
				{
					orderDraftId: "c".repeat(32),
					amount: 12345,
					currency,
					customer: { email: "till@example.com" },
					method: { type: "link" },
				},
				{ secretKey: SECRET_KEY },
			);
			expect(result).toMatchObject({
				status: "pending",
				paymentReference: `dc-${"c".repeat(32)}`,
				paymentUrl: "https://checkout.paystack.com/test-access-code",
			});
			expect(paystack.getLastInit()).toMatchObject({ amount: 12345, currency });
		});
	}

	it("Pay on their phone with a vendor's product sends the split and records the vendor's share", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(
			{ ...counterSettings, "settings:defaultCurrency": "KES" },
			paystack.fetch,
		);
		getCol("vendors").set("v1", vendorOnPaystack());

		const started = await counterCall(ctx, "admin/counter/sale", {
			input: {
				lines: [
					{ productId: "prod_vendor_scarf", quantity: 1 },
					{ productId: "prod_ticket", quantity: 1 },
				],
				method: { type: "link" },
			},
		});
		expect(started.status).toBe(200);
		const draft = String(started.body.orderDraftId);
		// KES 2,000 scarf less the vendor's 10% fee; the shop keeps its ticket and the fee.
		expect(paystack.getLastInit()).toMatchObject({
			amount: 350000,
			split: {
				type: "flat",
				bearer_type: "account",
				subaccounts: [{ subaccount: "ACCT_v1", share: 180000 }],
			},
		});

		const tx = paystack.transactions.get(`dc-${draft}`);
		if (!tx) throw new Error("initialize did not register a transaction");
		const charge = JSON.parse(chargeSuccess(`dc-${draft}`, draft, tx.id, 350000)) as {
			data: Record<string, unknown>;
		};
		charge.data.split = {
			split_code: "SPL_dynamic",
			shares: {
				paystack: 5250,
				integration: 164750,
				subaccounts: [{ amount: 180000, subaccount_code: "ACCT_v1" }],
			},
		};
		const payload = JSON.stringify(charge);
		expect((await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload))).status).toBe(200);

		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.channel).toBe("in_person");
		expect(order.providerSplits).toMatchObject({
			providerId: "paystack",
			allocations: [
				{
					vendorId: "v1",
					accountReference: "ACCT_v1",
					amount: { amount: 180000, currency: "KES" },
				},
			],
			platformRemainder: { amount: 164750, currency: "KES" },
		});
	});

	it("records the vendor's share from the webhook that follows the status check", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(
			{ ...counterSettings, "settings:defaultCurrency": "KES" },
			paystack.fetch,
		);
		getCol("vendors").set("v1", vendorOnPaystack());

		const started = await counterCall(ctx, "admin/counter/sale", {
			input: {
				lines: [
					{ productId: "prod_vendor_scarf", quantity: 1 },
					{ productId: "prod_ticket", quantity: 1 },
				],
				method: { type: "link" },
			},
		});
		const draft = String(started.body.orderDraftId);
		const tx = paystack.transactions.get(`dc-${draft}`);
		if (!tx) throw new Error("initialize did not register a transaction");
		// Paid; the status check finds it before any webhook arrives.
		const status = await counterCall(ctx, "admin/counter/status", {
			method: "GET",
			query: `?draft=${draft}`,
		});
		expect(status.body.status).toBe("paid");
		expect((Array.from(getCol("orders").values())[0] as Order).providerSplits).toBeUndefined();

		// charge.success then reports what each party was paid.
		const charge = JSON.parse(chargeSuccess(`dc-${draft}`, draft, tx.id, 350000)) as {
			data: Record<string, unknown>;
		};
		charge.data.split = {
			split_code: "SPL_dynamic",
			shares: {
				paystack: 5250,
				integration: 164750,
				subaccounts: [{ amount: 180000, subaccount_code: "ACCT_v1" }],
			},
		};
		const payload = JSON.stringify(charge);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		expect(res.status).toBe(200);

		expect(getCol("orders").size).toBe(1);
		const order = Array.from(getCol("orders").values())[0] as Order;
		expect(order.providerSplits).toMatchObject({
			providerId: "paystack",
			allocations: [
				{
					vendorId: "v1",
					accountReference: "ACCT_v1",
					amount: { amount: 180000, currency: "KES" },
				},
			],
			platformRemainder: { amount: 164750, currency: "KES" },
			providerFee: { amount: 5250, currency: "KES" },
		});
	});

	it("a vendor's product is offered by link only: no M-PESA prompt and no saved split", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(
			{ ...counterSettings, "settings:defaultCurrency": "KES" },
			paystack.fetch,
		);
		getCol("vendors").set("v1", vendorOnPaystack());

		const setup = await counterCall(ctx, "admin/counter/setup", { method: "GET" });
		expect(setup.body.splitMethods).toEqual(["link"]);
		const started = await counterCall(ctx, "admin/counter/sale", {
			input: {
				lines: [{ productId: "prod_vendor_scarf", quantity: 1 }],
				method: { type: "phone", phone: "0710 000 000" },
			},
		});
		expect(started.status).toBe(409);
		expect(String((started.body.error as { message: string }).message)).toBe(
			"Vendor scarf belongs to a vendor; take payment by Pay on their phone.",
		);
		expect(paystack.splits.size).toBe(0);
		expect(paystack.getLastCharge()).toBeNull();
	});

	it("a vendor's product can't go to a card terminal", async () => {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(counterSettings, paystack.fetch);
		getCol("vendors").set("v1", vendorOnPaystack());
		const started = await counterCall(ctx, "admin/counter/sale", {
			input: {
				lines: [{ productId: "prod_vendor_scarf", quantity: 1 }],
				method: { type: "terminal", terminalId: "TERM_front" },
				currency: "NGN",
			},
		});
		expect(started.status).toBe(409);
		expect(paystack.paymentRequests.size).toBe(0);
	});
});

describe("@dashcommerce/paystack free trials through core", () => {
	const DAY = 86_400_000;

	/** The ticket product sold monthly with a 14-day free trial. */
	function trialCart(sessionId: string): CartState {
		const cart = ticketCart(sessionId) as unknown as { items: Array<Record<string, unknown>> };
		cart.items = cart.items.map((item) => ({
			...item,
			subscriptionConfig: { interval: "month", intervalCount: 1, trialDays: 14 },
		}));
		return cart as unknown as CartState;
	}

	async function startTrial(sessionId: string, options: FakePaystackOptions = {}) {
		const paystack = fakePaystack(options);
		const harness = makeContext(paystackSettings, paystack.fetch);
		await harness.ctx.kv.set(`cart:${sessionId}`, trialCart(sessionId));
		const res = await startCheckout(harness.ctx, sessionId, { keepCart: true });
		expect(res.status).toBe(200);
		const { orderDraftId } = (await res.json()) as { orderDraftId: string };
		const init = paystack.getLastInit() ?? {};
		return { paystack, ...harness, orderDraftId, reference: String(init.reference), init };
	}

	/** Paystack's charge.success for the card check, as sent for a card payment. */
	function cardCheckSuccess(reference: string, orderDraftId: string, id: number, planCode: string) {
		return JSON.stringify({
			event: "charge.success",
			data: {
				id,
				reference,
				amount: 1000,
				currency: "KES",
				status: "success",
				channel: "card",
				customer: { email: "supporter@example.com", customer_code: "CUS_fake" },
				authorization: { authorization_code: "AUTH_fake", reusable: true, channel: "card" },
				metadata: { orderDraftId, trialPlanCode: planCode },
			},
		});
	}

	async function payCheck(started: Awaited<ReturnType<typeof startTrial>>) {
		const { paystack, ctx, reference, orderDraftId } = started;
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register the card check");
		const planCode = (started.init.metadata as Record<string, string>).trialPlanCode as string;
		const payload = cardCheckSuccess(reference, orderDraftId, tx.id, planCode);
		const res = await deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
		return { res, planCode };
	}

	async function deliverSigned(ctx: import("emdash").PluginContext, event: unknown) {
		const payload = JSON.stringify(event);
		return deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
	}

	function onlyOrder(getCol: (name: string) => Map<string, unknown>): Order & { id: string } {
		const rows = Array.from(getCol("orders").entries());
		expect(rows).toHaveLength(1);
		const [id, order] = rows[0] as [string, Order];
		return { ...order, id };
	}

	function cardCheck(order: Order): Record<string, unknown> {
		return order.metadata?.cardCheck as Record<string, unknown>;
	}

	it("takes a KES 10 card-only check with no plan, and creates the plan for the renewal", async () => {
		const { paystack, init } = await startTrial("sess_trial_init");
		expect(paystack.plans.size).toBe(1);
		const [code, plan] = Array.from(paystack.plans.entries())[0] ?? [];
		expect(plan?.body).toMatchObject({ amount: 150000, interval: "monthly", currency: "KES" });
		expect(init.amount).toBe(1000);
		expect(init.channels).toEqual(["card"]);
		expect(init.plan).toBeUndefined();
		expect(init.metadata).toMatchObject({ trialPlanCode: code });
		// Paystack makes no subscription until startTrialSubscription asks for one.
		expect(paystack.subscriptions).toHaveLength(0);
	});

	it("starts a Paystack subscription at the trial's end, links it trialing, and refunds the check", async () => {
		const started = await startTrial("sess_trial_ok");
		const { paystack, getCol } = started;
		const before = Date.now();
		const { res, planCode } = await payCheck(started);
		expect(res.status).toBe(200);

		const order = onlyOrder(getCol);
		expect(order.total.amount).toBe(0);
		expect(order.refundedTotal.amount).toBe(0);
		const check = cardCheck(order);
		expect(check).toMatchObject({ amount: 1000, subscription: "started", refund: "requested" });
		const trialEndsAt = String(check.trialEndsAt);
		expect(Date.parse(trialEndsAt)).toBeGreaterThanOrEqual(before + 14 * DAY);

		expect(paystack.subscriptionCreates).toEqual([
			{ customer: "CUS_fake", plan: planCode, authorization: "AUTH_fake", start_date: trialEndsAt },
		]);
		expect(paystack.subscriptions[0]).toMatchObject({
			next_payment_date: trialEndsAt,
			payments_count: 0,
		});

		expect(paystack.refunds).toHaveLength(1);
		expect(paystack.refunds[0]).toMatchObject({
			transaction: started.reference,
			amount: 1000,
			currency: "KES",
		});
		expect(String(paystack.refunds[0]?.merchant_note)).toContain(`cardcheck-${order.id}`);

		const sub = Array.from(getCol("subscriptions").values())[0] as Record<string, unknown>;
		expect(sub).toMatchObject({
			providerId: "paystack",
			providerSubscriptionId: planCode,
			providerSubscriptionRef: "SUB_1fake",
			providerSubscriptionToken: "token1fake",
			status: "trialing",
			trialEndsAt,
			currentPeriodEnd: trialEndsAt,
			renewalAmount: { currency: "KES", amount: 150000 },
		});
	});

	it("leaves one order, one subscription and one refund when Paystack and the thank-you page both confirm", async () => {
		const started = await startTrial("sess_trial_twice");
		const { paystack, ctx, getCol, orderDraftId } = started;

		const poll = async () =>
			(await sandbox.routes["orders/by-draft"].handler(
				{
					request: new Request(`http://test/orders/by-draft?id=${orderDraftId}`),
				} as unknown as import("emdash").RouteContext,
				ctx,
			)) as Response;

		const page = await poll();
		const body = (await page.json()) as {
			status: string;
			order?: { freeTrial?: Record<string, unknown> };
		};
		expect(body.status).toBe("ready");
		expect(body.order?.freeTrial).toMatchObject({
			cardCheck: { amount: 1000, currency: "KES" },
			refunded: true,
			started: true,
		});

		const { res } = await payCheck(started);
		expect(res.status).toBe(200);
		expect(getCol("orders").size).toBe(1);
		expect(getCol("subscriptions").size).toBe(1);
		expect(paystack.subscriptionCreates).toHaveLength(1);
		expect(paystack.refunds).toHaveLength(1);
	});

	it("leaves one of each when the webhook confirms first and the thank-you page polls after", async () => {
		const started = await startTrial("sess_trial_webhook_first");
		const { paystack, ctx, getCol, orderDraftId } = started;
		const { res } = await payCheck(started);
		expect(res.status).toBe(200);

		const page = (await sandbox.routes["orders/by-draft"].handler(
			{
				request: new Request(`http://test/orders/by-draft?id=${orderDraftId}`),
			} as unknown as import("emdash").RouteContext,
			ctx,
		)) as Response;
		const body = (await page.json()) as {
			status: string;
			order?: { freeTrial?: Record<string, unknown> };
		};
		expect(body.status).toBe("ready");
		expect(body.order?.freeTrial).toMatchObject({ started: true, refunded: true });
		expect(getCol("orders").size).toBe(1);
		expect(getCol("subscriptions").size).toBe(1);
		expect(paystack.subscriptionCreates).toHaveLength(1);
		expect(paystack.refunds).toHaveLength(1);
	});

	it("shows the thank-you page the trial order while Paystack can't create the subscription yet", async () => {
		const started = await startTrial("sess_trial_page_outage", { subscriptionOutages: 1 });
		const { paystack, ctx, orderDraftId } = started;
		const page = (await sandbox.routes["orders/by-draft"].handler(
			{
				request: new Request(`http://test/orders/by-draft?id=${orderDraftId}`),
			} as unknown as import("emdash").RouteContext,
			ctx,
		)) as Response;
		expect(page.status).toBe(200);
		const body = (await page.json()) as {
			status: string;
			order?: { freeTrial?: Record<string, unknown> };
		};
		expect(body.status).toBe("ready");
		expect(body.order?.freeTrial).toMatchObject({ started: false, refunded: false });
		expect(paystack.refunds).toHaveLength(0);

		// Paystack's webhook then finishes it.
		const { res } = await payCheck(started);
		expect(res.status).toBe(200);
		expect(paystack.subscriptions).toHaveLength(1);
		expect(paystack.refunds).toHaveLength(1);
	});

	it("keeps the trial when subscription.create arrives, before or after the check", async () => {
		const started = await startTrial("sess_trial_create_event");
		const { paystack, ctx, getCol } = started;
		const { planCode } = await payCheck(started);
		const row = paystack.subscriptions[0];
		if (!row) throw new Error("no Paystack subscription");
		const res = await deliverSigned(ctx, {
			event: "subscription.create",
			data: {
				subscription_code: row.subscription_code,
				email_token: row.email_token,
				status: "active",
				next_payment_date: row.next_payment_date,
				plan: { plan_code: planCode, interval: "monthly", currency: "KES" },
			},
		});
		expect(res.status).toBe(200);
		const sub = Array.from(getCol("subscriptions").values())[0] as { status: string };
		expect(sub.status).toBe("trialing");
	});

	it("records the first plan charge after the trial as a renewal and makes the subscription active", async () => {
		const started = await startTrial("sess_trial_first_charge");
		const { paystack, ctx, getCol } = started;
		const { planCode } = await payCheck(started);
		const before = Array.from(getCol("subscriptions").values())[0] as { trialEndsAt: string };

		const renewal = paystack.renew(planCode);
		const res = await deliverSigned(ctx, {
			event: "charge.success",
			data: {
				id: renewal.id,
				reference: renewal.reference,
				amount: renewal.amount,
				currency: "KES",
				status: "success",
				customer: { email: "supporter@example.com" },
				channel: "card",
				plan: { plan_code: planCode, interval: "monthly", currency: "KES" },
			},
		});
		expect(await res.json()).toMatchObject({ renewal: true });
		const after = Array.from(getCol("subscriptions").values())[0] as {
			status: string;
			currentPeriodStart: string;
		};
		expect(after.status).toBe("active");
		expect(after.currentPeriodStart).toBe(before.trialEndsAt);
		expect(getCol("orders").size).toBe(1);
		const invoice = Array.from(getCol("subscription_invoices").values())[0] as Record<string, unknown>;
		expect(invoice).toMatchObject({
			providerInvoiceId: renewal.reference,
			status: "paid",
			amount: { amount: 150000, currency: "KES" },
			periodStart: before.trialEndsAt,
		});
	});

	it("cancels during the trial with Paystack's disable, and stays trialing until it ends", async () => {
		const started = await startTrial("sess_trial_cancel");
		const { paystack, ctx, getCol } = started;
		await payCheck(started);
		const subId = Array.from(getCol("subscriptions").keys())[0] as string;

		const res = (await sandbox.routes["admin/subscriptions/action"].handler(
			{
				request: new Request(`http://test/admin/subscriptions/action?id=${subId}&action=cancel`, {
					method: "POST",
				}),
				input: {},
				user: ADMIN_USER,
			} as unknown as import("emdash").RouteContext,
			ctx,
		)) as Response;
		expect(res.status).toBe(200);
		expect(paystack.subscriptionCalls).toEqual([
			{ action: "disable", code: "SUB_1fake", token: "token1fake" },
		]);
		const sub = getCol("subscriptions").get(subId) as {
			status: string;
			cancelAtPeriodEnd: boolean;
		};
		expect(sub.status).toBe("trialing");
		expect(sub.cancelAtPeriodEnd).toBe(true);
	});

	it("refunds the check and cancels the order when the card can't be charged again", async () => {
		const started = await startTrial("sess_trial_not_reusable", { reusable: false });
		const { paystack, getCol } = started;
		const { res } = await payCheck(started);
		expect(res.status).toBe(200);
		const order = onlyOrder(getCol);
		expect(order.status).toBe("cancelled");
		expect(cardCheck(order)).toMatchObject({ subscription: "not_possible", refund: "requested" });
		expect(paystack.subscriptionCreates).toHaveLength(0);
		expect(paystack.refunds).toHaveLength(1);
		expect(getCol("subscriptions").size).toBe(0);
	});

	it("asks Paystack to redeliver when the subscription can't be created yet, and creates it once on the retry", async () => {
		const started = await startTrial("sess_trial_outage", { subscriptionOutages: 1 });
		const { paystack, getCol } = started;
		const first = await payCheck(started);
		expect(first.res.status).toBe(500);
		expect(cardCheck(onlyOrder(getCol))).toMatchObject({
			subscription: "pending",
			refund: "pending",
		});
		expect(paystack.refunds).toHaveLength(0);

		const retry = await payCheck(started);
		expect(retry.res.status).toBe(200);
		expect(paystack.subscriptions).toHaveLength(1);
		expect(cardCheck(onlyOrder(getCol))).toMatchObject({
			subscription: "started",
			refund: "requested",
		});
		expect(paystack.refunds).toHaveLength(1);
	});

	it("reuses the subscription a lost reply already created instead of making a second", async () => {
		const started = await startTrial("sess_trial_lost_reply");
		const { paystack } = started;
		const planCode = (started.init.metadata as Record<string, string>).trialPlanCode as string;
		const input = {
			paymentReference: started.reference,
			trialEndsAt: new Date(Date.now() + 14 * DAY).toISOString(),
			customerEmail: "supporter@example.com",
			currency: "KES",
		};
		const ctxLike = { http: { fetch: paystack.fetch } } as unknown as Parameters<
			NonNullable<typeof paystackPaymentProvider.startTrialSubscription>
		>[0];
		const start = paystackPaymentProvider.startTrialSubscription?.bind(paystackPaymentProvider);
		if (!start) throw new Error("no startTrialSubscription");
		const first = await start(ctxLike, input, { secretKey: SECRET_KEY });
		const again = await start(ctxLike, input, { secretKey: SECRET_KEY });
		expect(paystack.subscriptionCreates).toHaveLength(1);
		expect(again.providerSubscriptionRef).toBe(first.providerSubscriptionRef);
		expect(again).toMatchObject({ providerSubscriptionId: planCode, status: "trialing" });
	});

	it("records Paystack's refund.processed for the check on the check, not as an order refund", async () => {
		const started = await startTrial("sess_trial_refund_event");
		const { paystack, ctx, getCol } = started;
		await payCheck(started);
		const refund = paystack.refunds[0];
		const res = await deliverSigned(ctx, {
			event: "refund.processed",
			data: { id: refund?.id, status: "processed", transaction_reference: started.reference },
		});
		expect(await res.json()).toEqual({ received: true, cardCheck: true });
		const order = onlyOrder(getCol);
		expect(cardCheck(order).refund).toBe("succeeded");
		expect(order.refundedTotal.amount).toBe(0);
		expect(getCol("refunds").size).toBe(0);
	});
});

describe("@dashcommerce/paystack disputes through core", () => {
	async function paidOrder(session: string) {
		const paystack = fakePaystack();
		const { ctx, getCol } = makeContext(paystackSettings, paystack.fetch);
		const sent: Array<{ to: string; subject: string; text: string }> = [];
		Object.assign(ctx, {
			site: { url: "https://test.dashcommerce.dev", name: "Shop" },
			email: { send: async (m: { to: string; subject: string; text: string }) => sent.push(m) },
			users: {
				list: async () => ({
					items: [{ id: "u1", email: "owner@example.com", name: null, role: 50, createdAt: "" }],
				}),
			},
		});
		const initRes = await startCheckout(ctx, session);
		const { orderDraftId } = (await initRes.json()) as { orderDraftId: string };
		const reference = String(paystack.getLastInit()?.reference);
		const tx = paystack.transactions.get(reference);
		if (!tx) throw new Error("initialize did not register a transaction");
		const charge = chargeSuccess(reference, orderDraftId, tx.id);
		await deliverWebhook(ctx, charge, await sign(SECRET_KEY, charge));
		const order = Array.from(getCol("orders").values())[0] as Order;
		sent.length = 0; // drop the customer's order receipt
		return { ctx, getCol, sent, order, reference, transactionId: tx.id };
	}

	function disputeEvent(
		event: string,
		reference: string,
		transactionId: number,
		extra: Record<string, unknown> = {},
	) {
		return JSON.stringify({
			event,
			data: {
				id: 4455,
				status: "awaiting-merchant-feedback",
				resolution: null,
				refund_amount: 150000,
				currency: "KES",
				dueAt: "2026-12-01T09:00:00.000Z",
				category: "chargeback",
				transaction: { id: transactionId, reference, amount: 150000, currency: "KES" },
				...extra,
			},
		});
	}

	async function deliver(ctx: import("emdash").PluginContext, payload: string) {
		return deliverWebhook(ctx, payload, await sign(SECRET_KEY, payload));
	}

	it("marks the order disputed and emails the admins once", async () => {
		const { ctx, getCol, sent, order, reference, transactionId } = await paidOrder(
			"sess_paystack_dispute_open",
		);
		const create = disputeEvent("charge.dispute.create", reference, transactionId);
		const res = await deliver(ctx, create);
		expect(res.status).toBe(200);
		const after = getCol("orders").get(order.id) as Order;
		expect(after.disputes?.[0]).toMatchObject({
			providerId: "paystack",
			providerDisputeId: "4455",
			status: "open",
			dueAt: "2026-12-01T09:00:00.000Z",
		});
		expect(sent).toHaveLength(1);
		expect(sent[0]?.text).toContain("Paystack dashboard");

		// A repeat delivery and a reminder do not email again.
		expect(((await (await deliver(ctx, create)).json()) as { duplicate?: boolean }).duplicate).toBe(
			true,
		);
		await deliver(ctx, disputeEvent("charge.dispute.remind", reference, transactionId));
		expect(sent).toHaveLength(1);
	});

	it("counts a merchant-accepted dispute like a refund", async () => {
		const { ctx, getCol, order, reference, transactionId } = await paidOrder(
			"sess_paystack_dispute_lost",
		);
		await deliver(ctx, disputeEvent("charge.dispute.create", reference, transactionId));
		await deliver(
			ctx,
			disputeEvent("charge.dispute.resolve", reference, transactionId, {
				status: "resolved",
				resolution: "merchant-accepted",
			}),
		);
		const after = getCol("orders").get(order.id) as Order;
		expect(after.disputes?.[0]?.status).toBe("lost");
		expect(after.refundedTotal.amount).toBe(150000);
		expect(after.paymentStatus).toBe("refunded");
	});

	it("leaves the totals alone when the dispute is declined", async () => {
		const { ctx, getCol, order, reference, transactionId } = await paidOrder(
			"sess_paystack_dispute_won",
		);
		await deliver(ctx, disputeEvent("charge.dispute.create", reference, transactionId));
		await deliver(
			ctx,
			disputeEvent("charge.dispute.resolve", reference, transactionId, {
				status: "resolved",
				resolution: "declined",
			}),
		);
		const after = getCol("orders").get(order.id) as Order;
		expect(after.disputes?.[0]?.status).toBe("won");
		expect(after.refundedTotal.amount).toBe(0);
		expect(after.paymentStatus).toBe("paid");
	});

	it("reverses a lost dispute that Paystack later resolves in the shop's favour", async () => {
		const { ctx, getCol, order, reference, transactionId } = await paidOrder(
			"sess_paystack_dispute_lost_then_won",
		);
		await deliver(ctx, disputeEvent("charge.dispute.create", reference, transactionId));
		await deliver(
			ctx,
			disputeEvent("charge.dispute.resolve", reference, transactionId, {
				status: "resolved",
				resolution: "merchant-accepted",
			}),
		);
		// A second resolve for the same dispute is a new outcome, not a repeat.
		const won = await deliver(
			ctx,
			disputeEvent("charge.dispute.resolve", reference, transactionId, {
				status: "resolved",
				resolution: "declined",
				refund_amount: 0,
			}),
		);
		expect(((await won.json()) as { duplicate?: boolean }).duplicate).toBeUndefined();
		const after = getCol("orders").get(order.id) as Order;
		expect(after.disputes?.[0]?.status).toBe("won");
		expect(after.refundedTotal.amount).toBe(0);
		expect(after.paymentStatus).toBe("paid");
	});

	it("leaves a dispute without a transaction reference unhandled", () => {
		const event = paystackPaymentProvider.parseWebhookEvent(
			JSON.stringify({ event: "charge.dispute.create", data: { id: 1, currency: "KES" } }),
		);
		expect(event.type).toBe("unhandled");
	});

	it("leaves a resolved dispute with an unknown resolution unhandled", () => {
		const event = paystackPaymentProvider.parseWebhookEvent(
			disputeEvent("charge.dispute.resolve", "ref_1", 1, { resolution: "something-new" }),
		);
		expect(event.type).toBe("unhandled");
	});
});
