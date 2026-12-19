/**
 * PaymentProvider — gateway-agnostic checkout / webhook / refund seam.
 *
 * Hosted Stripe checkout, webhook verification, and admin refunds go through
 * this interface so additional processors (Paystack, a test mock, …) can plug
 * in without forking core. The built-in Stripe adapter wraps `src/stripe/*`
 * and must preserve current hosted Checkout, Tax, subscriptions, Connect,
 * and refund behaviour.
 *
 * Providers run in the EmDash sandbox: use `ctx.http.fetch` (never global
 * `fetch`) and `crypto.subtle` (never Node `crypto`).
 */

export interface PaymentProviderCustomer {
	email: string;
	name?: string;
	phone?: string;
}

export interface PaymentProviderAddress {
	firstName?: string;
	lastName?: string;
	line1?: string;
	line2?: string;
	city?: string;
	region?: string;
	postalCode?: string;
	country?: string;
	phone?: string;
}

/** One hosted-checkout line item. Amounts are integer minor units. */
export interface PaymentProviderLineItem {
	name: string;
	description?: string;
	amount: number;
	currency: string;
	quantity: number;
	images?: string[];
	metadata?: Record<string, string>;
	recurring?: {
		interval: "day" | "week" | "month" | "year";
		intervalCount: number;
	};
	taxBehavior?: "inclusive" | "exclusive";
}

export interface PaymentProviderShippingOption {
	id?: string;
	label: string;
	amount: number;
	currency: string;
	deliveryDays?: { minimum: number; maximum?: number };
	metadata?: Record<string, string>;
}

/**
 * One vendor's share of a split payment, computed by core from trusted cart
 * prices. Providers must not reprice or invent shares; they only route the
 * amounts to the account reference core supplies.
 */
export interface PaymentProviderSplitAllocation {
	vendorId: string;
	/**
	 * The provider's payout account id: a Flutterwave subaccount (`RS_…`) or a
	 * Paystack subaccount (`ACCT_…`).
	 */
	accountReference: string;
	/** Integer minor units owed to this vendor. */
	amountMinor: number;
}

/**
 * Hosted checkout request. Fields cover the Stripe Checkout capabilities
 * current routes actually send (shipping, billing collection, Stripe Tax,
 * subscription mode/trials/metadata, Connect transfer data + application
 * fees, discounts). Adapters ignore fields they do not support.
 */
export interface InitCheckoutInput {
	/** Our order-draft id — echoed in metadata so webhooks can correlate. */
	orderDraftId: string;
	/** Integer minor units, cart total. */
	amount: number;
	/**
	 * Subscription carts only: what each renewal charges, in integer minor
	 * units. Items at full price, their tax, and the chosen shipping method
	 * at its own rate (a coupon discounts the first payment only). Differs
	 * from `amount` when a coupon applies. Absent in payment mode.
	 */
	renewalAmount?: number;
	currency: string;
	customer: PaymentProviderCustomer;
	lineItems: PaymentProviderLineItem[];
	successUrl: string;
	cancelUrl: string;
	/** `payment` (default) or `subscription`. Must not be hard-coded by adapters. */
	mode?: "payment" | "subscription";
	billingAddress?: PaymentProviderAddress;
	shippingAddress?: PaymentProviderAddress;
	shippingOptions?: PaymentProviderShippingOption[];
	shippingAddressCollection?: { allowedCountries: string[] };
	billingAddressCollection?: "auto" | "required";
	automaticTax?: boolean;
	allowPromotionCodes?: boolean;
	clientReferenceId?: string;
	metadata?: Record<string, string>;
	/** Copied onto the PaymentIntent Stripe creates (`mode=payment` only). */
	paymentIntentMetadata?: Record<string, string>;
	paymentIntentReceiptEmail?: string;
	/** Connect destination charge routing (`mode=payment` only). */
	transferData?: { destination: string; amount?: number };
	applicationFeeAmount?: number;
	/** Copied onto the Subscription Stripe creates (`mode=subscription`). */
	subscriptionMetadata?: Record<string, string>;
	subscriptionTrialPeriodDays?: number;
	/** Provider coupon ids (Stripe Coupon id from createOneTimeCoupon). */
	discounts?: Array<{ coupon: string }>;
	/** Hint for gateways that restrict methods on the hosted page. */
	preferredChannels?: string[];
	/**
	 * Per-vendor shares for a split payment. Present only when the provider
	 * declares `capabilities.splits` and the cart has vendor-owned items.
	 * Sums to `total - platformRemainderMinor`.
	 */
	allocations?: PaymentProviderSplitAllocation[];
	/** Amount retained by the platform after every vendor allocation, in minor units. */
	platformRemainderMinor?: number;
	/**
	 * `hosted` (default): return a redirect. `on_page`: return an `on_page`
	 * result for the storefront to open over the page. Core asks for
	 * `on_page` only from providers that declare it in `checkoutStyles`.
	 */
	checkoutStyle?: CheckoutStyle;
}

/** How customers pay: on the provider's hosted page, or over the store's page. */
export type CheckoutStyle = "hosted" | "on_page";

/**
 * Browser side of on-page checkout. A provider package's client entry
 * registers one on `window.DashCommerceCheckoutClients[providerId]`, and the
 * storefront calls `open` with the `client` data from an `on_page` result.
 * Callbacks only steer the customer: payment is confirmed by the signed
 * webhook and the provider's live status, never by the browser.
 */
export interface OnPageCheckoutClient {
	open(
		client: Record<string, string>,
		callbacks: {
			/** The customer finished at the provider; go to the return URL. */
			onFinished(): void;
			/** The customer closed the provider's window without paying. */
			onClosed(): void;
			onError(message: string): void;
		},
	): void;
}

declare global {
	interface Window {
		DashCommerceCheckoutClients?: Record<string, OnPageCheckoutClient>;
	}
}

export type InitCheckoutResult = (
	| {
			kind: "redirect";
			/** Hosted session id (Stripe Checkout Session id, Paystack access code, …). */
			checkoutReference: string;
			redirectUrl: string;
	  }
	| {
			kind: "pending";
			checkoutReference: string;
	  }
	| {
			/**
			 * Pay over the store's page. `client` is handed to the provider's
			 * browser client (see the package's checkout-client entry), e.g.
			 * Paystack's `{ accessCode }`. Never trusted as proof of payment.
			 * Public: `create-session` sends it to the browser as JSON, so
			 * never put a secret key or webhook secret in it.
			 */
			kind: "on_page";
			checkoutReference: string;
			client: Record<string, string>;
	  }
) & {
	/**
	 * A free trial started with a card check (see
	 * `capabilities.subscriptionTrials`): the shopper pays this small amount
	 * now instead of the first payment, and core refunds it once the provider
	 * has set up the subscription. Integer minor units, cart currency.
	 */
	cardCheck?: { amount: number };
};

export interface VerifyWebhookInput {
	/** Exact raw body bytes as received — never a re-serialised parse. */
	rawBody: string;
	/** The header that routed this webhook to the provider (see `webhookHeaders`). */
	signatureHeader: string;
	secret: string;
	/**
	 * Every request header, for schemes that sign over more than one
	 * (Standard Webhooks: `webhook-id`, `webhook-timestamp`,
	 * `webhook-signature`). Core's webhook route always passes it.
	 */
	headers?: Headers;
	/**
	 * The provider's saved credentials, for schemes that sign a header with
	 * the API key rather than the webhook secret (Paystack's
	 * `x-paystack-signature`). Core's webhook route always passes it.
	 */
	credentials?: PaymentProviderCredentials;
}

export interface VerifyWebhookResult {
	ok: boolean;
	reason?: string;
}

/**
 * Normalised webhook event after signature verification.
 *
 * `checkoutReference` is the hosted session / access code.
 * `paymentReference` is the captured payment id used for refunds
 * (Stripe PaymentIntent id — never a Checkout Session id).
 * `providerEventId` is the provider's native event id (Stripe `event.id`)
 * and is what webhook routes use for delivery dedupe.
 */
export type NormalizedPaymentEvent =
	| {
			type: "charge.succeeded";
			orderDraftId: string;
			providerId: string;
			providerEventId: string;
			checkoutReference?: string;
			paymentReference: string;
			amount: number;
			currency: string;
			customer: PaymentProviderCustomer;
			shippingAddress?: PaymentProviderAddress;
			billingAddress?: PaymentProviderAddress;
			channel?: string;
			/**
			 * Provider-reported settlement of a split payment, when the
			 * provider returns one. Amounts are integer minor units. Core
			 * stores it on the order for reconciliation; it never changes the
			 * vendor shares core computed.
			 */
			splitSettlement?: {
				allocations: Array<{ accountReference: string; amountMinor: number }>;
				platformRemainderMinor?: number;
				providerFeeMinor?: number;
				currency?: string;
				raw?: unknown;
			};
			/**
			 * Present when this charge belongs to a provider-managed
			 * subscription. Core records the first payment as an order and
			 * later charges as subscription invoices.
			 */
			subscription?: ProviderSubscriptionInfo;
			raw: unknown;
	  }
	| {
			type: "charge.failed";
			orderDraftId: string;
			providerId: string;
			providerEventId: string;
			checkoutReference?: string;
			paymentReference?: string;
			reason?: string;
			raw: unknown;
	  }
	| {
			/**
			 * A provider-managed subscription changed state outside a charge
			 * (e.g. Flutterwave's `subscription.cancelled`). Core updates the
			 * local row; it does not create an order or an invoice.
			 */
			type: "subscription.updated";
			providerId: string;
			providerEventId: string;
			/**
			 * The id core stores (`ProviderSubscriptionInfo.providerSubscriptionId`).
			 * May be missing when the event only names the provider's own
			 * subscription id; then `providerSubscriptionRef` must be set.
			 */
			providerSubscriptionId?: string;
			/**
			 * The provider's own id for the subscription, when it differs from
			 * `providerSubscriptionId` (Paystack: the `SUB_…` code, where core
			 * stores the plan code). Core remembers it whenever an event carries
			 * both, and matches later events that carry only this one.
			 */
			providerSubscriptionRef?: string;
			/**
			 * A token the provider needs, with the ref, to change the
			 * subscription later (Paystack: `email_token`). Core keeps it on
			 * the local row and passes it back to the subscription methods.
			 */
			providerSubscriptionToken?: string;
			status: ProviderSubscriptionInfo["status"];
			currentPeriodStart?: string;
			currentPeriodEnd?: string;
			cancelAtPeriodEnd?: boolean;
			canceledAt?: string;
			raw: unknown;
	  }
	| {
			/**
			 * A refund this store created moved on at the provider (e.g.
			 * Paystack's `refund.processed`). `providerRefundId` is the id
			 * `refund()` returned. Settled refunds never move back to pending.
			 */
			type: "refund.updated";
			providerId: string;
			providerEventId: string;
			providerRefundId: string;
			status: "pending" | "succeeded" | "failed";
			paymentReference?: string;
			raw: unknown;
	  }
	| {
			/**
			 * A customer disputed a payment (chargeback), or the dispute moved
			 * on. Core finds the order by `paymentReference`, records the
			 * dispute, emails the store's admins about a new open one, and
			 * counts a lost one like a refund. Evidence is answered in the
			 * provider's dashboard, never through core.
			 */
			type: "dispute.updated";
			providerId: string;
			providerEventId: string;
			providerDisputeId: string;
			paymentReference: string;
			/** `won` means the store keeps the money; `lost` means it goes back. */
			status: "open" | "won" | "lost";
			/** Disputed amount in integer minor units. */
			amount: number;
			currency: string;
			reason?: string;
			/** ISO date-time by which the merchant must answer, when known. */
			dueAt?: string;
			raw: unknown;
	  }
	| {
			type: "unhandled";
			providerEventType: string;
			providerEventId?: string;
			raw: unknown;
	  };

export interface CreateRefundInput {
	/**
	 * Captured payment id from the original charge (Stripe PaymentIntent id).
	 * Must not be a checkout/session reference.
	 */
	paymentReference: string;
	/**
	 * Caller-supplied unique id for this refund attempt. Used as the
	 * provider idempotency key so two legitimate partial refunds of the
	 * same amount against the same payment do not collapse.
	 */
	refundRequestId: string;
	/** Minor units. Omit for a full refund. */
	amount?: number;
	currency: string;
	reason?: string;
	metadata?: Record<string, string>;
	/** Called immediately before submitting a new refund, after checking provider history. */
	beforeDispatch?: () => Promise<void>;
}

export interface RefundResult {
	providerRefundId: string;
	refundRequestId: string;
	status: "pending" | "succeeded" | "failed";
	amount: number;
	currency: string;
}

export interface PaymentProviderCredentials {
	secretKey: string;
	webhookSecret?: string;
	/**
	 * The provider's browser-side public key, when it has one. Used by
	 * providers whose on-page checkout needs it in the browser (Flutterwave
	 * Inline). Never a secret, but saved with the same settings plumbing.
	 */
	publicKey?: string;
}

/** Subset of PluginContext a provider may use. */
export interface PaymentProviderRuntimeContext {
	http?: {
		fetch: (url: string, init?: RequestInit) => Promise<Response>;
	};
	log: {
		info: (msg: string, meta?: Record<string, unknown>) => void;
		warn: (msg: string, meta?: Record<string, unknown>) => void;
		error: (msg: string, meta?: Record<string, unknown>) => void;
	};
}

export interface PaymentProviderCapabilities {
	/** Merchant-engine discounts on hosted checkout (Stripe one-time coupons). */
	coupons?: boolean;
	/** Connect / destination charges + application fees. */
	connect?: boolean;
	/** Recurring `mode: "subscription"` checkout. */
	subscriptions?: boolean;
	/**
	 * When `cancelSubscription` ends a subscription. `period_end`: the
	 * customer keeps what they paid for and the subscription ends when the
	 * period does (Paystack's disable), so the admin offers "Cancel at
	 * period end" only. Missing means `immediate` (the admin offers "Cancel
	 * now" only). Stripe offers both.
	 */
	subscriptionCancel?: "immediate" | "period_end";
	/**
	 * Split one payment across vendor payout accounts (Flutterwave
	 * subaccounts, Paystack splits). Core then sends `allocations` on
	 * `initCheckout`.
	 */
	splits?: boolean;
	/**
	 * True when the provider can refund a split payment through core.
	 * Missing means yes (Stripe Connect refunds work, though vendor shares
	 * are not clawed back). Declare `false` when the provider's API cannot
	 * refund a split charge; core then refuses before calling it and tells
	 * the merchant to use the provider's dashboard.
	 */
	splitRefunds?: boolean;
	/**
	 * True when one checkout can pay several sellers: more than one vendor, or
	 * a vendor and the platform's own lines. Missing means the same as
	 * `splits`. Where it is false a marketplace cart holds one seller's lines.
	 */
	multiSellerCheckout?: boolean;
	/**
	 * How the provider runs a subscription's free trial when it can't start
	 * one on its own checkout. `card_check`: `initCheckout` takes a small
	 * card charge (and returns `cardCheck`), core creates the trial order
	 * for 0, then calls `startTrialSubscription` and refunds the card check.
	 * Missing: core refuses trial carts for this provider (Stripe runs
	 * trials on its own checkout and needs neither).
	 */
	subscriptionTrials?: "card_check";
}

/** How the admin settings form shows and validates one credential. */
export interface PaymentProviderCredentialField {
	label?: string;
	/** Accepted prefixes, e.g. `["sk_test_", "rk_test_"]`. Omit to accept any non-empty value. */
	prefixes?: readonly string[];
	help?: string;
}

/** What a provider's `checkConnection` reports to the Settings button. */
export interface ConnectionCheckResult {
	ok: boolean;
	/** One line for the merchant, e.g. "Connected in test mode." */
	message: string;
	/** Which kind of key is saved, when the provider can tell. */
	mode?: "test" | "live";
}

/**
 * Provider-reported subscription state. `providerSubscriptionId` is the id
 * the provider uses for cancel/resume; for Flutterwave it is the payment
 * plan id, because DashCommerce creates one plan per subscription.
 */
export interface ProviderSubscriptionInfo {
	providerSubscriptionId: string;
	status:
		| "active"
		| "trialing"
		| "past_due"
		| "canceled"
		| "paused"
		| "unpaid"
		| "incomplete"
		| "incomplete_expired";
	currentPeriodStart?: string;
	currentPeriodEnd?: string;
	cancelAtPeriodEnd?: boolean;
	canceledAt?: string;
	trialEndsAt?: string;
	/** Integer minor units, when the provider reports it. */
	amount?: number;
	currency?: string;
	interval?: "day" | "week" | "month" | "year";
	intervalCount?: number;
	/** The provider's own subscription id and token, when it reports them (see `Subscription`). */
	providerSubscriptionRef?: string;
	providerSubscriptionToken?: string;
}

/**
 * Which subscription a lifecycle method acts on. Core passes the ref and
 * token it has stored for the subscription, when it has them, so a provider
 * that needs them need not look them up again.
 */
export interface ProviderSubscriptionActionInput {
	providerSubscriptionId: string;
	providerSubscriptionRef?: string;
	providerSubscriptionToken?: string;
}

/** What `startTrialSubscription` needs to subscribe the card that passed the check. */
export interface StartTrialSubscriptionInput {
	/** The card check's payment reference, as `charge.succeeded` reported it. */
	paymentReference: string;
	/** When the trial ends and the first renewal is charged. */
	trialEndsAt: string;
	customerEmail: string;
	currency: string;
}

/** The earlier checkout `cancelCheckout` is asked to stop. */
export interface CancelCheckoutInput {
	/** The `checkoutReference` that `initCheckout` returned for it. */
	checkoutReference: string;
	/** The `redirectUrl` that `initCheckout` returned, for a hosted checkout. */
	checkoutUrl?: string;
	orderDraftId: string;
}

/**
 * Where the earlier checkout stands. `cancelled` also covers one that had
 * already expired, been cancelled or failed: it can no longer be paid.
 * `paid` and `processing` mean it can't be stopped, so core refuses the new
 * attempt.
 */
export interface CancelCheckoutResult {
	status: "cancelled" | "paid" | "processing";
}

export interface PaymentStatusResult {
	status: "pending" | "succeeded" | "failed";
	paymentReference?: string;
	/** The checkout reference reported by the provider's verification API. */
	checkoutReference?: string;
	amount?: number;
	currency?: string;
	reason?: string;
	/** Present when the payment is a subscription charge. */
	subscription?: ProviderSubscriptionInfo;
}

/** A bank or mobile-money provider in a country, for payout onboarding. */
export interface PaymentProviderBank {
	code: string;
	name: string;
}

export interface ResolvePayoutAccountInput {
	accountNumber: string;
	bankCode: string;
}

export interface CreatePayoutAccountInput {
	accountNumber: string;
	bankCode: string;
	/** ISO-2 country of the account. */
	country: string;
	businessName: string;
	businessEmail: string;
	businessMobile: string;
	businessContact?: string;
	businessContactMobile?: string;
	/**
	 * Default split type stored on the payout account, when the provider has
	 * one. Core still sends exact per-vendor allocations on each payment; this
	 * is only the account's fallback configuration.
	 */
	splitType?: "percentage" | "flat";
	/** Decimal percentage (0.1) or a major-unit flat amount, per `splitType`. */
	splitValue?: number;
	metadata?: Record<string, string>;
}

/** What a provider returns after creating a vendor payout account. */
export interface CreatedPayoutAccount {
	accountReference: string;
	/** Absent when the provider cannot resolve account names. */
	accountName?: string;
	/** False when the provider created the account but has not verified it. */
	verified?: boolean;
	bankName?: string;
	bankCode?: string;
	country?: string;
	/** Last four digits, never the full account number. */
	maskedAccountNumber?: string;
	metadata?: Record<string, string>;
}

/**
 * How staff take payment at a counter: a prompt on the customer's phone
 * (M-PESA and other mobile money), a card terminal, or a payment link the
 * customer opens on their own phone (shown as a QR code, or shared by
 * WhatsApp, SMS or email).
 */
export type InPersonMethodType = "phone" | "terminal" | "link";

/** A provider's card terminal the merchant can push a payment to. */
export interface PaymentProviderTerminal {
	id: string;
	name: string;
}

/**
 * An in-person (counter) payment. Core has already priced the sale, held the
 * stock and stored the order draft; the provider only asks for the money.
 */
export interface StartInPersonPaymentInput {
	orderDraftId: string;
	/** Integer minor units. */
	amount: number;
	currency: string;
	/**
	 * `email` is always set: the customer's, else the shop's email from
	 * Settings, else the signed-in staff member's (some providers refuse a
	 * charge without one).
	 */
	customer: { email: string; phone?: string };
	method:
		| { type: "phone"; phone: string }
		| { type: "terminal"; terminalId: string }
		| { type: "link" };
	/**
	 * Per-vendor shares, as for online checkout. Present only for a sale
	 * with vendor-owned items, and only for a method the provider lists in
	 * `inPersonSplitMethods`. Sums to `amount - platformRemainderMinor`.
	 */
	allocations?: PaymentProviderSplitAllocation[];
	platformRemainderMinor?: number;
	/** The same draft metadata online checkout sends (`orderDraftId`, `sessionId`, …). */
	metadata?: Record<string, string>;
	/** Where the provider's page sends the customer after paying (`link` only). */
	returnUrl?: string;
}

export interface StartInPersonPaymentResult {
	/**
	 * What core passes to `getPaymentStatus` while it waits, and stores on
	 * the order. A `charge.succeeded` webhook for the payment must carry the
	 * same `paymentReference`.
	 */
	paymentReference: string;
	/** Usually `pending`: the customer still has to approve. */
	status: "pending" | "succeeded" | "failed";
	/** The provider's reason, when it refused at once. */
	reason?: string;
	/**
	 * `link` only: the provider's own payment page for this sale. Core shows
	 * it as a QR code and offers it to share; it must be an https URL.
	 */
	paymentUrl?: string;
}

export interface PaymentProvider {
	readonly id: string;
	readonly label: string;
	/**
	 * Features this adapter actually implements. Missing/false means
	 * hosted checkout must reject the cart rather than silently drop
	 * coupons, Connect splits, or subscriptions.
	 */
	readonly capabilities?: PaymentProviderCapabilities;

	/**
	 * Request headers that identify this provider's webhooks, in order of
	 * preference, e.g. `["paystack-signature", "x-paystack-signature"]`.
	 * `x-<id>-signature` is always recognised as well. The first one present
	 * is passed as `signatureHeader`. `stripe-signature` is reserved.
	 */
	readonly webhookHeaders?: readonly string[];

	/** Checkout styles this provider supports. Defaults to `["hosted"]`. */
	readonly checkoutStyles?: readonly CheckoutStyle[];

	/** One line for the provider card in Settings, e.g. "Card and M-Pesa in Kenya". */
	readonly description?: string;

	/**
	 * The provider's official logo for its card in Settings: an https URL or
	 * a `data:image/…` URI. Core ships no third-party logos; without one the
	 * card shows a lettered tile in `brandColour` (#rrggbb).
	 */
	readonly logo?: string;
	readonly brandColour?: string;

	/**
	 * True when the provider's hosted page collects the customer's email and
	 * address itself (Stripe Checkout does). Otherwise the storefront must
	 * collect them, and checkout refuses to start a payment without them.
	 */
	readonly collectsCustomerDetails?: boolean;

	/**
	 * Credentials the merchant enters in admin settings, saved as
	 * `settings:<id>SecretKey`, `settings:<id>WebhookSecret` and
	 * `settings:<id>PublicKey`.
	 */
	readonly credentialFields?: {
		secretKey?: PaymentProviderCredentialField;
		webhookSecret?: PaymentProviderCredentialField;
		/**
		 * The browser-side public key, for on-page checkout that needs one
		 * (Flutterwave Inline). Settings shows the field only when declared.
		 */
		publicKey?: PaymentProviderCredentialField;
	};

	/** True if this provider can charge `currency` (ISO-4217). */
	supportsCurrency(currency: string): boolean;

	initCheckout(
		ctx: PaymentProviderRuntimeContext,
		input: InitCheckoutInput,
		credentials: PaymentProviderCredentials,
	): Promise<InitCheckoutResult>;

	verifyWebhook(input: VerifyWebhookInput): Promise<VerifyWebhookResult>;

	/**
	 * Parse an already-verified raw body. Must return `unhandled` (not throw)
	 * on malformed JSON or unknown event types.
	 */
	parseWebhookEvent(rawBody: string): NormalizedPaymentEvent;

	refund(
		ctx: PaymentProviderRuntimeContext,
		input: CreateRefundInput,
		credentials: PaymentProviderCredentials,
	): Promise<RefundResult>;

	formatAmount(amount: number, currency: string): string;

	/**
	 * Optional live retrieve. Generic webhooks call this when present so
	 * a spoofed amount/currency in the payload cannot silently match a
	 * cart in a different currency.
	 */
	getPaymentStatus?(
		ctx: PaymentProviderRuntimeContext,
		paymentReference: string,
		credentials: PaymentProviderCredentials,
	): Promise<PaymentStatusResult>;

	/**
	 * Optional: stop an earlier checkout that hasn't been paid, so pressing
	 * Pay again doesn't leave two payable at once. Core calls it before it
	 * starts the shopper's next attempt. Throw an `Error` when the provider
	 * can't say (an outage or an unclear answer); core then logs a warning
	 * and goes on, and a late payment for the earlier attempt is still held
	 * as a duplicate. Without this method the earlier checkout stays open
	 * until the provider expires it.
	 */
	cancelCheckout?(
		ctx: PaymentProviderRuntimeContext,
		input: CancelCheckoutInput,
		credentials: PaymentProviderCredentials,
	): Promise<CancelCheckoutResult>;

	/**
	 * Provider-managed subscription lifecycle. Optional and independent;
	 * core falls back to its Stripe Billing path for Stripe subscriptions.
	 * The provider id is the one core stored on the local subscription.
	 */
	getSubscription?(
		ctx: PaymentProviderRuntimeContext,
		providerSubscriptionId: string,
		credentials: PaymentProviderCredentials,
	): Promise<ProviderSubscriptionInfo>;

	cancelSubscription?(
		ctx: PaymentProviderRuntimeContext,
		input: ProviderSubscriptionActionInput & { atPeriodEnd?: boolean },
		credentials: PaymentProviderCredentials,
	): Promise<ProviderSubscriptionInfo>;

	/**
	 * Undo a cancel at period end before the period ends. Optional: the admin
	 * offers "Keep subscription" only for providers that implement it.
	 */
	keepSubscription?(
		ctx: PaymentProviderRuntimeContext,
		input: ProviderSubscriptionActionInput,
		credentials: PaymentProviderCredentials,
	): Promise<ProviderSubscriptionInfo>;

	resumeSubscription?(
		ctx: PaymentProviderRuntimeContext,
		input: ProviderSubscriptionActionInput,
		credentials: PaymentProviderCredentials,
	): Promise<ProviderSubscriptionInfo>;

	/**
	 * What a card-check free trial charges to check the card, in minor units,
	 * by currency (see `capabilities.subscriptionTrials`). Read by the
	 * storefront to tell the shopper before they pay.
	 */
	cardCheckAmounts?: Readonly<Record<string, number>>;

	/**
	 * Start the subscription for a card-check free trial (see
	 * `capabilities.subscriptionTrials`), billing first at `trialEndsAt`.
	 * Must be idempotent: called again for the same payment, return the
	 * subscription already made. Throw {@link TrialNotPossibleError} when the
	 * card can't be billed later (no reusable authorisation); core then
	 * refunds the card check and cancels the trial order. Any other error is
	 * retried.
	 */
	startTrialSubscription?(
		ctx: PaymentProviderRuntimeContext,
		input: StartTrialSubscriptionInput,
		credentials: PaymentProviderCredentials,
	): Promise<ProviderSubscriptionInfo>;

	/**
	 * Optional check behind the "Test connection" button in Settings: one
	 * read-only call with the saved credentials. It must not create or change
	 * anything at the provider. Return `ok: false` with a message the merchant
	 * can act on (wrong key, missing permission); don't throw for those.
	 */
	checkConnection?(
		ctx: PaymentProviderRuntimeContext,
		credentials: PaymentProviderCredentials,
	): Promise<ConnectionCheckResult>;

	/**
	 * In-person (counter) payments. Declare the methods the provider can take
	 * and implement `startInPersonPayment`; core polls `getPaymentStatus`
	 * (required for counter sales) until the payment is settled. The order is
	 * created through the same path as an online one, from the webhook or
	 * from that status check, whichever comes first.
	 */
	readonly inPersonMethods?: readonly InPersonMethodType[];

	/**
	 * The in-person methods that can carry a vendor split (`allocations`).
	 * A counter sale with vendor-owned items is offered only these; with
	 * none, such a sale is refused and has to be sold online.
	 */
	readonly inPersonSplitMethods?: readonly InPersonMethodType[];

	/**
	 * Currencies a method is limited to, e.g. `{ phone: ["KES"] }` for an
	 * M-PESA prompt. A method not listed takes every currency the provider
	 * supports. Core offers only the methods that fit the sale's currency.
	 */
	readonly inPersonCurrencies?: Readonly<Partial<Record<InPersonMethodType, readonly string[]>>>;

	/** The merchant's card terminals, for the `terminal` method. */
	listTerminals?(
		ctx: PaymentProviderRuntimeContext,
		credentials: PaymentProviderCredentials,
	): Promise<PaymentProviderTerminal[]>;

	startInPersonPayment?(
		ctx: PaymentProviderRuntimeContext,
		input: StartInPersonPaymentInput,
		credentials: PaymentProviderCredentials,
	): Promise<StartInPersonPaymentResult>;

	/**
	 * Provider-managed payout onboarding. When a provider implements these,
	 * Vendors can list banks, resolve an account name and create a vendor
	 * payout account without sending the merchant to the provider's
	 * dashboard. All three are optional and independent.
	 */
	listPayoutBanks?(
		ctx: PaymentProviderRuntimeContext,
		country: string,
		credentials: PaymentProviderCredentials,
	): Promise<PaymentProviderBank[]>;

	/**
	 * ISO 3166-1 alpha-2 countries this store's account can pay vendors in.
	 * Core lets a vendor choose only from these. Return `null` when the
	 * provider cannot tell for this account; core then accepts any country
	 * and leaves the refusal to the provider. A provider that omits the
	 * method is treated the same way.
	 */
	listPayoutCountries?(
		ctx: PaymentProviderRuntimeContext,
		credentials: PaymentProviderCredentials,
	): Promise<readonly string[] | null>;

	/**
	 * ISO 3166-1 alpha-2 countries where `resolvePayoutAccount` can confirm
	 * an account name, for a provider whose look-up only works in some
	 * countries. In any other country the Vendors page doesn't ask for a
	 * look-up and saves the account as unverified. Omit it when the look-up
	 * works wherever the provider pays out.
	 */
	payoutVerificationCountries?: readonly string[];

	resolvePayoutAccount?(
		ctx: PaymentProviderRuntimeContext,
		input: ResolvePayoutAccountInput,
		credentials: PaymentProviderCredentials,
	): Promise<{ accountName: string }>;

	createPayoutAccount?(
		ctx: PaymentProviderRuntimeContext,
		input: CreatePayoutAccountInput,
		credentials: PaymentProviderCredentials,
	): Promise<CreatedPayoutAccount>;
}
