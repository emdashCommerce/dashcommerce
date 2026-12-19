/**
 * @experimental PaymentProvider conformance helpers.
 *
 * Not part of the public API. Do not re-export from package entry points
 * (`@dashcommerce/core` or `@dashcommerce/core/payment-provider`). Import
 * from this source path in tests only.
 *
 * The suite takes a provider factory plus fixtures and checks the interface
 * contract with mocked HTTP. It never calls the network.
 */

import { minorUnitsFactor, parse } from "../../money";
import { isRefundRefusedError } from "../errors";
import type {
	CancelCheckoutInput,
	CancelCheckoutResult,
	CreateRefundInput,
	InitCheckoutInput,
	InitCheckoutResult,
	NormalizedPaymentEvent,
	PaymentProvider,
	PaymentProviderCredentials,
	PaymentProviderRuntimeContext,
	PaymentStatusResult,
	ProviderSubscriptionActionInput,
	ProviderSubscriptionInfo,
	RefundResult,
	StartTrialSubscriptionInput,
	VerifyWebhookResult,
} from "../types";

/** Checks the suite can skip or mark as an expected fail without changing provider code. */
export type PaymentProviderConformanceGap =
	| "formatAmountZeroDecimal"
	| "formatAmountTwoDecimal"
	| "webhookSignatures"
	| "providerErrors"
	| "refundRefusal"
	| "registration"
	| "subscriptions"
	| "subscriptionTrials"
	| "cancelCheckout";

export interface PaymentProviderConformanceHttpRequest {
	url: string;
	method: string;
	body?: unknown;
}

export interface PaymentProviderWebhookFixtures {
	/** Raw body used for signature tests and parseWebhookEvent shape checks. */
	rawBody: string;
	/** Secret the provider should accept. */
	secret: string;
	/** Build a valid signature header for `rawBody` using `secret`. */
	sign: (rawBody: string, secret: string) => string | Promise<string>;
	/**
	 * Extra request headers for schemes that read more than `signatureHeader`
	 * (Paystack's `paystack-signature` / `x-paystack-signature`).
	 */
	headers?: (signatureHeader: string) => Headers;
}

/** Fixtures for the subscription check; required when the provider has `capabilities.subscriptions`. */
export interface PaymentProviderSubscriptionFixtures {
	/** Subscription the cancel checks act on. `respond` answers its HTTP. */
	action: ProviderSubscriptionActionInput;
	/** Raw webhook bodies that must parse to a valid `subscription.updated`. */
	webhookBodies?: string[];
	/**
	 * A checkout this provider refuses (for example two subscriptions in one
	 * cart). `initCheckout` must throw a `CheckoutRefusedError` before any
	 * provider HTTP call.
	 */
	refusedCheckoutInput?: Partial<InitCheckoutInput>;
}

/**
 * Fixtures for the free-trial check; required when the provider declares
 * `capabilities.subscriptionTrials: "card_check"`.
 */
export interface PaymentProviderSubscriptionTrialFixtures {
	/**
	 * Answers the trial checks' HTTP in place of `respond`. It may keep state:
	 * the idempotency check starts the same trial twice and expects the
	 * second call to find the subscription the first one made.
	 */
	respond?: (request: PaymentProviderConformanceHttpRequest) => Response | Promise<Response>;
	/** Overrides for the trial checkout (a subscription cart with a trial is filled in). */
	checkoutInput?: Partial<InitCheckoutInput>;
	/** A paid card check whose card can be billed later. */
	start: StartTrialSubscriptionInput;
	/** A paid card check whose card can't be billed later. */
	notPossible: StartTrialSubscriptionInput;
}

export interface PaymentProviderConformanceOptions {
	createProvider: () => PaymentProvider;
	/**
	 * Optional factory used only for refund/status error cases when the
	 * adapter ignores HTTP (the in-memory mock). Real HTTP adapters omit this
	 * and fail through the mocked 502 response.
	 */
	createProviderForHttpError?: () => PaymentProvider;
	credentials: PaymentProviderCredentials;
	webhook: PaymentProviderWebhookFixtures;
	/**
	 * Answer provider HTTP for success-path shape checks. Must not call the
	 * network. Omit when the provider does not use `ctx.http` (the mock).
	 */
	respond?: (request: PaymentProviderConformanceHttpRequest) => Response | Promise<Response>;
	/**
	 * Optional: answer provider HTTP so that the provider clearly refuses the
	 * refund (for example a minimum amount). When given, `refund` must throw
	 * core's `RefundRefusedError` (checked by its code), so the admin learns
	 * that nothing was refunded. Omit when the provider can't tell a refusal
	 * from an unclear answer; core then treats every error as unconfirmed.
	 */
	refundRefusal?: (request: PaymentProviderConformanceHttpRequest) => Response | Promise<Response>;
	/** Captured payment id used for refund and status calls. */
	paymentReference: string;
	checkoutInput?: Partial<InitCheckoutInput>;
	/** Two-decimal ISO code for formatAmount round-trip. Defaults to KES. */
	twoDecimalCurrency?: string;
	/** Zero-decimal ISO code for formatAmount round-trip. Defaults to JPY. */
	zeroDecimalCurrency?: string;
	/**
	 * Registry hooks from the same module instance the adapter registers
	 * with. The kit does not import the registry itself, so source tests and
	 * published `@dashcommerce/core/payment-provider` consumers do not split
	 * state.
	 */
	registry: {
		register: (provider: PaymentProvider) => void;
		get: (id: string) => PaymentProvider | undefined;
	};
	/** Restore registry state after each check. */
	resetRegistry?: () => void;
	/**
	 * Known contract gaps. The bun wrapper marks these as expected-fail and
	 * still runs the assertion so a later fix surfaces as a passing `it.failing`.
	 */
	knownGaps?: Partial<Record<PaymentProviderConformanceGap, string>>;
	/** Subscription fixtures; see {@link PaymentProviderSubscriptionFixtures}. */
	subscriptions?: PaymentProviderSubscriptionFixtures;
	/** Free-trial fixtures; see {@link PaymentProviderSubscriptionTrialFixtures}. */
	subscriptionTrials?: PaymentProviderSubscriptionTrialFixtures;
	/**
	 * The earlier checkout to stop; required when the provider implements
	 * `cancelCheckout`. `respond` answers its HTTP.
	 */
	cancelCheckout?: CancelCheckoutInput;
}

export interface PaymentProviderConformanceCheck {
	id: PaymentProviderConformanceGap | "methodsAndShapes";
	name: string;
	/** When set, the bun wrapper uses `it.failing` and this reason. */
	gap?: string;
	run: () => Promise<void>;
}

const TWO_DECIMAL_MINOR = 2500;
const ZERO_DECIMAL_MINOR = 1000;

const REQUIRED_METHODS = [
	"supportsCurrency",
	"initCheckout",
	"verifyWebhook",
	"parseWebhookEvent",
	"refund",
	"formatAmount",
] as const;

const EVENT_TYPES = new Set([
	"charge.succeeded",
	"charge.failed",
	"subscription.updated",
	"refund.updated",
	"dispute.updated",
	"unhandled",
]);

function defaultCheckoutInput(overrides: Partial<InitCheckoutInput> = {}): InitCheckoutInput {
	const currency = (overrides.currency ?? "KES").toUpperCase();
	const amount = overrides.amount ?? TWO_DECIMAL_MINOR;
	const { currency: _ignoredCurrency, amount: _ignoredAmount, ...rest } = overrides;
	return {
		orderDraftId: "0123456789abcdef0123456789abcdef",
		customer: { email: "conformance@example.com" },
		lineItems: [
			{
				name: "Conformance item",
				amount,
				currency,
				quantity: 1,
			},
		],
		successUrl: "https://shop.example/thank-you",
		cancelUrl: "https://shop.example/checkout",
		...rest,
		currency,
		amount,
	};
}

function silentLog(): PaymentProviderRuntimeContext["log"] {
	return { info() {}, warn() {}, error() {} };
}

function runtimeFromFetch(
	fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): PaymentProviderRuntimeContext {
	return { http: { fetch: fetchImpl }, log: silentLog() };
}

function successRuntime(
	respond: PaymentProviderConformanceOptions["respond"],
): PaymentProviderRuntimeContext {
	return runtimeFromFetch(async (url, init) => {
		if (!respond) {
			throw new Error(
				"PaymentProvider conformance: this adapter called ctx.http.fetch but no respond fixture was provided",
			);
		}
		let body: unknown;
		if (typeof init?.body === "string" && init.body.length > 0) {
			try {
				body = JSON.parse(init.body);
			} catch {
				body = init.body;
			}
		}
		return respond({
			url,
			method: (init?.method ?? "GET").toUpperCase(),
			body,
		});
	});
}

function errorRuntime(): PaymentProviderRuntimeContext {
	return runtimeFromFetch(async () => {
		return new Response(JSON.stringify({ status: false, message: "conformance: provider error" }), {
			status: 502,
			headers: { "Content-Type": "application/json" },
		});
	});
}

async function withoutNetwork<T>(fn: () => Promise<T>): Promise<T> {
	const original = globalThis.fetch;
	globalThis.fetch = (() => {
		throw new Error(
			"PaymentProvider conformance forbids network access; providers must use ctx.http.fetch",
		);
	}) as typeof fetch;
	try {
		return await fn();
	} finally {
		globalThis.fetch = original;
	}
}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isInitCheckoutResult(value: unknown): value is InitCheckoutResult {
	if (!value || typeof value !== "object") return false;
	const result = value as InitCheckoutResult;
	if (result.kind === "redirect") {
		return isNonEmptyString(result.checkoutReference) && isNonEmptyString(result.redirectUrl);
	}
	if (result.kind === "pending") {
		return isNonEmptyString(result.checkoutReference);
	}
	if (result.kind === "on_page") {
		return (
			isNonEmptyString(result.checkoutReference) &&
			!!result.client &&
			typeof result.client === "object" &&
			!Array.isArray(result.client)
		);
	}
	return false;
}

function isNormalizedPaymentEvent(value: unknown): value is NormalizedPaymentEvent {
	if (!value || typeof value !== "object") return false;
	const event = value as NormalizedPaymentEvent;
	if (!EVENT_TYPES.has(event.type)) return false;
	if (event.type === "unhandled") {
		return typeof event.providerEventType === "string";
	}
	if (event.type === "charge.succeeded") {
		return (
			isNonEmptyString(event.orderDraftId) &&
			isNonEmptyString(event.providerId) &&
			isNonEmptyString(event.providerEventId) &&
			isNonEmptyString(event.paymentReference) &&
			typeof event.amount === "number" &&
			Number.isInteger(event.amount) &&
			isNonEmptyString(event.currency) &&
			!!event.customer &&
			typeof event.customer.email === "string"
		);
	}
	if (event.type === "charge.failed") {
		return isNonEmptyString(event.orderDraftId) && isNonEmptyString(event.providerEventId);
	}
	if (event.type === "subscription.updated") {
		// Either id may name the subscription; a token is only usable with a ref.
		const named =
			isNonEmptyString(event.providerSubscriptionId) ||
			isNonEmptyString(event.providerSubscriptionRef);
		const optionalOk = (value: unknown) => value === undefined || isNonEmptyString(value);
		return (
			named &&
			isNonEmptyString(event.providerEventId) &&
			optionalOk(event.providerSubscriptionId) &&
			optionalOk(event.providerSubscriptionRef) &&
			optionalOk(event.providerSubscriptionToken) &&
			(event.providerSubscriptionToken === undefined ||
				isNonEmptyString(event.providerSubscriptionRef))
		);
	}
	if (event.type === "refund.updated") {
		return isNonEmptyString(event.providerRefundId) && isNonEmptyString(event.providerEventId);
	}
	if (event.type === "dispute.updated") {
		return (
			isNonEmptyString(event.providerId) &&
			isNonEmptyString(event.providerEventId) &&
			isNonEmptyString(event.providerDisputeId) &&
			isNonEmptyString(event.paymentReference) &&
			(event.status === "open" || event.status === "won" || event.status === "lost") &&
			typeof event.amount === "number" &&
			Number.isInteger(event.amount) &&
			event.amount >= 0 &&
			isNonEmptyString(event.currency)
		);
	}
	return false;
}

function isVerifyWebhookResult(value: unknown): value is VerifyWebhookResult {
	if (!value || typeof value !== "object") return false;
	const result = value as VerifyWebhookResult;
	if (typeof result.ok !== "boolean") return false;
	if (result.reason !== undefined && typeof result.reason !== "string") return false;
	return true;
}

function isRefundResult(value: unknown): value is RefundResult {
	if (!value || typeof value !== "object") return false;
	const result = value as RefundResult;
	return (
		isNonEmptyString(result.providerRefundId) &&
		isNonEmptyString(result.refundRequestId) &&
		(result.status === "pending" || result.status === "succeeded" || result.status === "failed") &&
		typeof result.amount === "number" &&
		Number.isInteger(result.amount) &&
		isNonEmptyString(result.currency)
	);
}

const SUBSCRIPTION_STATUSES = new Set<string>([
	"active",
	"trialing",
	"past_due",
	"canceled",
	"paused",
	"unpaid",
	"incomplete",
	"incomplete_expired",
] satisfies ProviderSubscriptionInfo["status"][]);

function isProviderSubscriptionInfo(value: unknown): value is ProviderSubscriptionInfo {
	if (!value || typeof value !== "object") return false;
	const info = value as ProviderSubscriptionInfo;
	return isNonEmptyString(info.providerSubscriptionId) && SUBSCRIPTION_STATUSES.has(info.status);
}

function isPaymentStatusResult(value: unknown): value is PaymentStatusResult {
	if (!value || typeof value !== "object") return false;
	const result = value as PaymentStatusResult;
	return result.status === "pending" || result.status === "succeeded" || result.status === "failed";
}

function isCancelCheckoutResult(value: unknown): value is CancelCheckoutResult {
	if (!value || typeof value !== "object") return false;
	const status = (value as CancelCheckoutResult).status;
	return status === "cancelled" || status === "paid" || status === "processing";
}

function refundInput(
	options: PaymentProviderConformanceOptions,
	overrides: Partial<CreateRefundInput> = {},
): CreateRefundInput {
	return {
		paymentReference: options.paymentReference,
		refundRequestId: "conformance-refund-1",
		amount: TWO_DECIMAL_MINOR,
		currency: (options.checkoutInput?.currency ?? "KES").toUpperCase(),
		...overrides,
	};
}

async function assertFormatAmountRoundTrip(
	provider: PaymentProvider,
	amount: number,
	currency: string,
): Promise<void> {
	assert(minorUnitsFactor(currency) > 0, `unknown currency ${currency}`);
	const formatted = provider.formatAmount(amount, currency);
	assert(
		typeof formatted === "string" && formatted.length > 0,
		"formatAmount must return a string",
	);
	let parsedAmount: number;
	try {
		parsedAmount = parse(formatted, currency).amount;
	} catch (err) {
		throw new Error(
			`formatAmount(${amount}, ${currency}) returned ${JSON.stringify(formatted)} which money.parse cannot read: ${
				err instanceof Error ? err.message : String(err)
			}`,
		);
	}
	assert(
		parsedAmount === amount,
		`formatAmount(${amount}, ${currency}) round-trip expected ${amount} minor units, got ${parsedAmount} from ${JSON.stringify(formatted)}`,
	);
}

async function expectHandledProviderFailure(
	action: () => Promise<unknown>,
	kind: "refund" | "status",
): Promise<void> {
	let result: unknown;
	try {
		result = await action();
	} catch (err) {
		if (kind === "refund" && isRefundRefusedError(err)) {
			throw new Error(
				"refund reported a provider 5xx as refused; an unclear answer may hide a refund that was made, so throw a plain Error",
			);
		}
		if (err instanceof Error && err.message.trim().length > 0) return;
		throw new Error(
			`${kind} threw a non-Error value (${String(err)}); provider errors must be Error instances callers can catch`,
		);
	}
	if (kind === "status" && isPaymentStatusResult(result) && result.status === "failed") return;
	if (kind === "refund" && isRefundResult(result) && result.status === "failed") return;
	throw new Error(
		`${kind} returned ${JSON.stringify(result)} despite a provider HTTP error; return status "failed" or throw an Error`,
	);
}

async function runMethodsAndShapes(options: PaymentProviderConformanceOptions): Promise<void> {
	await withoutNetwork(async () => {
		const provider = options.createProvider();
		assert(isNonEmptyString(provider.id), "PaymentProvider.id must be a non-empty string");
		assert(isNonEmptyString(provider.label), "PaymentProvider.label must be a non-empty string");
		for (const method of REQUIRED_METHODS) {
			assert(typeof provider[method] === "function", `PaymentProvider.${method} is required`);
		}

		const currency = (options.checkoutInput?.currency ?? "KES").toUpperCase();
		const supported = provider.supportsCurrency(currency);
		assert(typeof supported === "boolean", "supportsCurrency must return a boolean");
		assert(
			typeof provider.supportsCurrency("") === "boolean",
			"supportsCurrency must return a boolean for an empty code",
		);

		const ctx = successRuntime(options.respond);
		const checkout = await provider.initCheckout(
			ctx,
			defaultCheckoutInput(options.checkoutInput),
			options.credentials,
		);
		assert(
			isInitCheckoutResult(checkout),
			`initCheckout must return redirect | pending | on_page, got ${JSON.stringify(checkout)}`,
		);

		let parsed: NormalizedPaymentEvent;
		try {
			parsed = provider.parseWebhookEvent(options.webhook.rawBody);
		} catch (err) {
			throw new Error(
				`parseWebhookEvent threw on a fixture body; it must return unhandled instead (${
					err instanceof Error ? err.message : String(err)
				})`,
			);
		}
		assert(
			isNormalizedPaymentEvent(parsed),
			`parseWebhookEvent must return a NormalizedPaymentEvent, got ${JSON.stringify(parsed)}`,
		);

		let malformed: NormalizedPaymentEvent;
		try {
			malformed = provider.parseWebhookEvent("{not json");
		} catch (err) {
			throw new Error(
				`parseWebhookEvent must return unhandled on malformed JSON, not throw (${
					err instanceof Error ? err.message : String(err)
				})`,
			);
		}
		assert(
			malformed.type === "unhandled",
			"parseWebhookEvent must return unhandled on malformed JSON",
		);

		const refund = await provider.refund(ctx, refundInput(options), options.credentials);
		assert(
			isRefundResult(refund),
			`refund must return a RefundResult, got ${JSON.stringify(refund)}`,
		);
		assert(refund.refundRequestId === "conformance-refund-1", "refund must echo refundRequestId");

		if (provider.getPaymentStatus) {
			const status = await provider.getPaymentStatus(
				ctx,
				options.paymentReference,
				options.credentials,
			);
			assert(
				isPaymentStatusResult(status),
				`getPaymentStatus must return a PaymentStatusResult, got ${JSON.stringify(status)}`,
			);
		}

		const formatted = provider.formatAmount(TWO_DECIMAL_MINOR, currency);
		assert(
			typeof formatted === "string" && formatted.length > 0,
			"formatAmount must return a string",
		);
	});
}

async function runWebhookSignatures(options: PaymentProviderConformanceOptions): Promise<void> {
	await withoutNetwork(async () => {
		const provider = options.createProvider();
		const { rawBody, secret, sign } = options.webhook;
		const goodHeader = await sign(rawBody, secret);
		const headersFor = (signatureHeader: string) =>
			options.webhook.headers?.(signatureHeader) ??
			new Headers({ "x-webhook-signature": signatureHeader });

		const accepted = await provider.verifyWebhook({
			rawBody,
			signatureHeader: goodHeader,
			secret,
			headers: headersFor(goodHeader),
			credentials: options.credentials,
		});
		assert(isVerifyWebhookResult(accepted), "verifyWebhook must return { ok, reason? }");
		assert(
			accepted.ok === true,
			`verifyWebhook rejected a good signature: ${accepted.reason ?? ""}`,
		);

		const badHeader = await sign(rawBody, `${secret}-wrong`);
		const rejected = await provider.verifyWebhook({
			rawBody,
			signatureHeader: badHeader,
			secret,
			headers: headersFor(badHeader),
			credentials: options.credentials,
		});
		assert(
			isVerifyWebhookResult(rejected),
			"verifyWebhook must return { ok, reason? } for a bad signature",
		);
		assert(
			rejected.ok === false,
			"verifyWebhook must reject a signature produced with a different secret",
		);
		assert(
			typeof rejected.reason === "string" && rejected.reason.length > 0,
			"verifyWebhook must explain why a bad signature failed",
		);
	});
}

async function runProviderErrors(options: PaymentProviderConformanceOptions): Promise<void> {
	await withoutNetwork(async () => {
		const provider = (options.createProviderForHttpError ?? options.createProvider)();
		const ctx = errorRuntime();
		const input = refundInput(options);

		await expectHandledProviderFailure(
			() => provider.refund(ctx, input, options.credentials),
			"refund",
		);

		const getPaymentStatus = provider.getPaymentStatus;
		if (getPaymentStatus) {
			await expectHandledProviderFailure(
				() => getPaymentStatus(ctx, options.paymentReference, options.credentials),
				"status",
			);
		}
	});
}

async function runSubscriptions(options: PaymentProviderConformanceOptions): Promise<void> {
	await withoutNetwork(async () => {
		const provider = options.createProvider();
		const cancelMode = provider.capabilities?.subscriptionCancel;
		assert(
			cancelMode === undefined || cancelMode === "immediate" || cancelMode === "period_end",
			`capabilities.subscriptionCancel must be "immediate" or "period_end", got ${JSON.stringify(cancelMode)}`,
		);
		if (!provider.capabilities?.subscriptions) return;

		const fixtures = options.subscriptions;
		assert(
			fixtures,
			"a provider with capabilities.subscriptions needs `subscriptions` fixtures in its conformance test",
		);
		const cancelSubscription = provider.cancelSubscription;
		assert(
			typeof cancelSubscription === "function",
			"a provider with capabilities.subscriptions must implement cancelSubscription",
		);
		assert(
			provider.resumeSubscription === undefined ||
				typeof provider.resumeSubscription === "function",
			"resumeSubscription, when present, must be a function (core offers Resume only then)",
		);
		assert(
			provider.keepSubscription === undefined || typeof provider.keepSubscription === "function",
			"keepSubscription, when present, must be a function (core offers Keep only then)",
		);

		for (const rawBody of fixtures.webhookBodies ?? []) {
			const event = provider.parseWebhookEvent(rawBody);
			assert(
				event.type === "subscription.updated" && isNormalizedPaymentEvent(event),
				`subscription webhook must parse to a valid subscription.updated (an id or a ref, a token only with a ref), got ${JSON.stringify(event)}`,
			);
		}

		// Core asks for the cancel the provider declares, and shows the result.
		const atPeriodEnd = cancelMode === "period_end";
		const cancelled = await cancelSubscription(
			successRuntime(options.respond),
			{ ...fixtures.action, atPeriodEnd },
			options.credentials,
		);
		assert(
			isProviderSubscriptionInfo(cancelled),
			`cancelSubscription must return a ProviderSubscriptionInfo, got ${JSON.stringify(cancelled)}`,
		);
		if (atPeriodEnd) {
			assert(
				cancelled.cancelAtPeriodEnd === true && cancelled.status !== "canceled",
				`subscriptionCancel "period_end": cancelSubscription must leave the subscription running with cancelAtPeriodEnd true, got ${JSON.stringify(cancelled)}`,
			);
		} else {
			assert(
				cancelled.status === "canceled",
				`subscriptionCancel "immediate" (the default): cancelSubscription must return status "canceled", got ${JSON.stringify(cancelled)}`,
			);
		}

		let threw: unknown;
		try {
			await cancelSubscription(
				errorRuntime(),
				{ ...fixtures.action, atPeriodEnd },
				options.credentials,
			);
		} catch (err) {
			threw = err;
		}
		assert(
			threw instanceof Error && threw.message.trim().length > 0,
			"cancelSubscription must throw an Error with a message when the provider answers with an error",
		);

		if (fixtures.refusedCheckoutInput) {
			let calls = 0;
			const counting = runtimeFromFetch(async () => {
				calls += 1;
				throw new Error("conformance: a refused checkout must not call the provider");
			});
			let refused: unknown;
			try {
				await provider.initCheckout(
					counting,
					defaultCheckoutInput(fixtures.refusedCheckoutInput),
					options.credentials,
				);
			} catch (err) {
				refused = err;
			}
			assert(
				(refused as { code?: unknown } | undefined)?.code === "checkout_refused",
				`initCheckout must throw a CheckoutRefusedError for the refused checkout fixture, got ${String(refused)}`,
			);
			assert(calls === 0, `a refused checkout called the provider ${calls} time(s)`);
		}
	});
}

async function runSubscriptionTrials(options: PaymentProviderConformanceOptions): Promise<void> {
	await withoutNetwork(async () => {
		const provider = options.createProvider();
		const mode = provider.capabilities?.subscriptionTrials;
		if (mode === undefined) return;
		assert(
			mode === "card_check",
			`capabilities.subscriptionTrials must be "card_check", got ${JSON.stringify(mode)}`,
		);
		assert(
			provider.capabilities?.subscriptions === true,
			"capabilities.subscriptionTrials needs capabilities.subscriptions",
		);
		const fixtures = options.subscriptionTrials;
		assert(
			fixtures,
			'a provider with subscriptionTrials "card_check" needs `subscriptionTrials` fixtures in its conformance test',
		);
		const start = provider.startTrialSubscription;
		assert(
			typeof start === "function",
			'a provider with subscriptionTrials "card_check" must implement startTrialSubscription',
		);
		const ctx = successRuntime(fixtures.respond ?? options.respond);

		// Checkout charges the card check, not the first payment.
		const input = defaultCheckoutInput({
			mode: "subscription",
			subscriptionTrialPeriodDays: 14,
			lineItems: [
				{
					name: "Conformance subscription",
					amount: TWO_DECIMAL_MINOR,
					currency: (fixtures.checkoutInput?.currency ?? "KES").toUpperCase(),
					quantity: 1,
					recurring: { interval: "month", intervalCount: 1 },
				},
			],
			...fixtures.checkoutInput,
		});
		const checkout = await provider.initCheckout(ctx, input, options.credentials);
		const amount = checkout.cardCheck?.amount;
		assert(
			Number.isSafeInteger(amount) && (amount as number) > 0,
			`initCheckout on a trial cart must return cardCheck with a positive integer amount, got ${JSON.stringify(checkout.cardCheck)}`,
		);
		const declared = provider.cardCheckAmounts?.[input.currency];
		assert(
			declared === undefined || declared === amount,
			`cardCheckAmounts.${input.currency} (${declared}) must match the card check initCheckout charges (${amount})`,
		);

		// A retry after a lost reply must not make a second subscription.
		const first = await start(ctx, fixtures.start, options.credentials);
		const again = await start(ctx, fixtures.start, options.credentials);
		assert(
			isProviderSubscriptionInfo(first) && isProviderSubscriptionInfo(again),
			`startTrialSubscription must return a ProviderSubscriptionInfo, got ${JSON.stringify(first)}`,
		);
		assert(
			first.providerSubscriptionId === again.providerSubscriptionId &&
				first.providerSubscriptionRef === again.providerSubscriptionRef,
			`startTrialSubscription must be idempotent: the same payment gave ${JSON.stringify(first)} then ${JSON.stringify(again)}`,
		);

		let threw: unknown;
		try {
			await start(ctx, fixtures.notPossible, options.credentials);
		} catch (err) {
			threw = err;
		}
		assert(
			(threw as { code?: unknown } | undefined)?.code === "trial_not_possible",
			`startTrialSubscription must throw a TrialNotPossibleError when the card can't be billed later, got ${String(threw)}`,
		);
	});
}

async function runRefundRefusal(
	options: PaymentProviderConformanceOptions,
	respond: NonNullable<PaymentProviderConformanceOptions["refundRefusal"]>,
): Promise<void> {
	await withoutNetwork(async () => {
		const provider = options.createProvider();
		let thrown: unknown;
		try {
			await provider.refund(successRuntime(respond), refundInput(options), options.credentials);
		} catch (err) {
			thrown = err;
		}
		assert(thrown !== undefined, "refund must throw when the provider refuses it");
		assert(
			isRefundRefusedError(thrown),
			`a refused refund must throw RefundRefusedError (code "refund_refused"), got ${String(thrown)}`,
		);
	});
}

async function runCancelCheckout(options: PaymentProviderConformanceOptions): Promise<void> {
	await withoutNetwork(async () => {
		const provider = options.createProvider();
		if (provider.cancelCheckout === undefined) return;
		assert(
			typeof provider.cancelCheckout === "function",
			"cancelCheckout, when present, must be a function",
		);
		const input = options.cancelCheckout;
		assert(
			input,
			"a provider with cancelCheckout needs `cancelCheckout` fixtures in its conformance test",
		);

		const result = await provider.cancelCheckout(
			successRuntime(options.respond),
			input,
			options.credentials,
		);
		assert(
			isCancelCheckoutResult(result),
			`cancelCheckout must return { status: "cancelled" | "paid" | "processing" }, got ${JSON.stringify(result)}`,
		);

		// Core goes on with the new attempt after an error, but must not be
		// told an earlier checkout was stopped when the provider never said so.
		let failure: unknown;
		let answered: unknown;
		try {
			answered = await provider.cancelCheckout(errorRuntime(), input, options.credentials);
		} catch (err) {
			failure = err;
		}
		assert(
			failure !== undefined,
			`cancelCheckout returned ${JSON.stringify(answered)} despite a provider HTTP error; throw an Error`,
		);
		assert(
			failure instanceof Error && failure.message.trim().length > 0,
			`cancelCheckout threw a non-Error value (${String(failure)}); provider errors must be Error instances callers can catch`,
		);
	});
}

function runRegistration(options: PaymentProviderConformanceOptions): void {
	const provider = options.createProvider();
	options.registry.register(provider);
	const found = options.registry.get(provider.id);
	assert(found, `register did not add "${provider.id}" to the registry`);
	assert(found.id === provider.id, `registry returned "${found.id}" instead of "${provider.id}"`);
	options.registry.register(provider);
	const again = options.registry.get(provider.id);
	assert(again?.id === provider.id, "second register must leave the provider in the registry");
}

/**
 * Build the conformance checks for a provider. Test files should run these
 * through `describePaymentProviderConformance` so known gaps become
 * `it.failing` cases instead of silent skips.
 */
export function paymentProviderConformanceChecks(
	options: PaymentProviderConformanceOptions,
): PaymentProviderConformanceCheck[] {
	const twoDecimal = (options.twoDecimalCurrency ?? "KES").toUpperCase();
	const zeroDecimal = (options.zeroDecimalCurrency ?? "JPY").toUpperCase();
	const gaps = options.knownGaps ?? {};

	return [
		{
			id: "methodsAndShapes",
			name: "required methods exist and return the documented shapes",
			run: () => runMethodsAndShapes(options),
		},
		{
			id: "formatAmountTwoDecimal",
			name: `formatAmount round-trips a two-decimal currency (${twoDecimal})`,
			gap: gaps.formatAmountTwoDecimal,
			run: async () => {
				const provider = options.createProvider();
				await assertFormatAmountRoundTrip(provider, TWO_DECIMAL_MINOR, twoDecimal);
			},
		},
		{
			id: "formatAmountZeroDecimal",
			name: `formatAmount round-trips a zero-decimal currency (${zeroDecimal})`,
			gap: gaps.formatAmountZeroDecimal,
			run: async () => {
				const provider = options.createProvider();
				await assertFormatAmountRoundTrip(provider, ZERO_DECIMAL_MINOR, zeroDecimal);
			},
		},
		{
			id: "webhookSignatures",
			name: "verifyWebhook accepts a good signature and rejects a bad one",
			gap: gaps.webhookSignatures,
			run: () => runWebhookSignatures(options),
		},
		{
			id: "providerErrors",
			name: "refund and getPaymentStatus handle provider errors without unhandled exceptions",
			gap: gaps.providerErrors,
			run: () => runProviderErrors(options),
		},
		...(options.refundRefusal
			? [
					{
						id: "refundRefusal" as const,
						name: "refund throws RefundRefusedError when the provider refuses it",
						gap: gaps.refundRefusal,
						run: () =>
							runRefundRefusal(
								options,
								options.refundRefusal as NonNullable<typeof options.refundRefusal>,
							),
					},
				]
			: []),
		{
			id: "registration",
			name: "registration in the registry works and is idempotent",
			gap: gaps.registration,
			run: async () => {
				runRegistration(options);
			},
		},
		{
			id: "subscriptions",
			name: "subscription events, cancel and checkout refusals follow the contract",
			gap: gaps.subscriptions,
			run: () => runSubscriptions(options),
		},
		{
			id: "subscriptionTrials",
			name: "card-check free trials follow the contract",
			gap: gaps.subscriptionTrials,
			run: () => runSubscriptionTrials(options),
		},
		{
			id: "cancelCheckout",
			name: "cancelCheckout reports where the earlier checkout stands and throws on provider errors",
			gap: gaps.cancelCheckout,
			run: () => runCancelCheckout(options),
		},
	];
}
