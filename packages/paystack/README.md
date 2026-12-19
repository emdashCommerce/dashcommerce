# @dashcommerce/paystack

A Paystack `PaymentProvider` for DashCommerce. Customers pay on Paystack's hosted page by card or M-Pesa (Paystack's `mobile_money` channel). DashCommerce creates the order when Paystack's signed `charge.success` webhook arrives and the transaction is confirmed with Paystack.

> **Needs `@dashcommerce/core` 0.6.0 or later.** Vendor splits use the payout and split types and the currency refusal that arrive in core 0.6.0.

## What it does

| Area | Behaviour |
|---|---|
| Checkout | `POST /transaction/initialize`, then a redirect to Paystack's hosted page. The reference is `dc-<orderDraftId>`, since Paystack allows only `-`, `.`, `=` and alphanumerics |
| Webhook | Verifies both of Paystack's signature schemes in constant time with Web Crypto, choosing by the header value. See [Webhook signatures](#webhook-signatures) |
| Confirmation | Core calls `getPaymentStatus`, which uses `GET /transaction/verify/:reference`, before creating the order. The amount and currency come from Paystack's record, not the webhook body. `success`, `reversed` and `reversal-pending` count as paid (Paystack reports the last two after partial refunds too); `failed` as failed; `abandoned`, `ongoing`, `pending`, `processing` and `queued` as pending. An unknown status is reported as pending, never as paid. A `reversed` or `reversal-pending` payment whose refunds (other than failed ones) add up to the whole amount is reported as failed, so a webhook retry that arrives after a full refund creates no order |
| Duplicates | Paystack webhooks carry no event id, so the provider builds one: `charge.success:<reference>` and `<event>:<refund id>` (for example `refund.failed:19244346`). Core records it before the handler runs, so a repeat or overlapping delivery is skipped, and a failed refund is reversed once. If confirming with Paystack fails (Paystack down, or the payment not yet successful), core releases the record, so Paystack's retry still creates the order. Any other failure keeps the record, as it does for Stripe: Paystack's retry is then answered as a duplicate, and the order has to be recovered by hand. Core's unique index on the payment reference also refuses a second order for the same payment |
| Draft lookup | From `metadata.orderDraftId`, or from the `dc-<draftId>` reference if Paystack returns no metadata |
| Return URL | Core's success URL minus Stripe's `{CHECKOUT_SESSION_ID}` placeholder; Paystack appends its own `trxref` and `reference` |
| Refunds | `POST /refund` by transaction reference, with `(refundRequestId=<id>)` in `merchant_note`. Paystack takes no idempotency key for refunds and accepts an identical second refund as a new one, so the provider first looks up the transaction's numeric id, lists its refunds, and returns any non-failed refund already tagged with this `refundRequestId` instead of creating another. The tag is read only from the end of the note, and brackets are stripped from the reason, so a reason cannot pose as another request. This guards retries, not two simultaneous calls with the same id: both could pass the check before either refund exists, so core must not run the same refund request concurrently. M-Pesa refunds go back to the customer's phone. A readable 400, 401, 403, 404 or 422 from `POST /refund` (for example "The minimum amount you may send in a single refund at this time is: KES5.00") is a refusal: nothing was refunded, so the provider throws core's `RefundRefusedError` and the admin can change the refund. A 429, a 5xx, a network error or an unreadable answer may hide a refund Paystack made, so core holds the order as unconfirmed until the same request is checked again. Refund statuses map as `processed` → succeeded, `failed` → failed, and `pending`, `processing`, `needs-attention` → pending. `refund.*` webhooks become core's `refund.updated`, matched by the refund id. Paystack's documented sample shows only `refund_reference`, but real test-mode deliveries carry `id` (as a string, e.g. `"19244346"`) and a null `refund_reference`; an event without an id is left unhandled rather than matched by guesswork |
| Disputes | `charge.dispute.create`, `charge.dispute.remind` and `charge.dispute.resolve` become core's `dispute.updated`, so the shop's admins are emailed when a dispute is first seen (including one on a renewal charge). Check the deadline for each dispute in the Paystack dashboard. DashCommerce shows the provider-supplied deadline when available. A `merchant-accepted` resolution is a lost dispute and counts like a refund; `declined` is won. Paystack's docs don't show the payload, so the provider reads the dispute `id`, `transaction.reference`, `refund_amount` (or the transaction amount), `currency`, `dueAt` (or `due_at`) and `resolution`, and leaves the event unhandled if the id, reference, amount or a known resolution is missing. Answer disputes in the Paystack dashboard |
| Currencies | KES, NGN, GHS, ZAR and USD. Your Paystack account must be enabled for the currency you sell in |
| On-page checkout | With checkout set to "On your page", Paystack's Popup opens over the store's checkout using the `access_code` from initialise. `inline.js` loads only when the customer presses Pay. The Popup's success callback only sends the customer to the thank-you page; the order still comes from the signed webhook and a live verify |
| Pressing Pay again | Paystack can't cancel an earlier checkout. To limit how long an abandoned checkout can still be paid, set Payment Session Timeout in your Paystack dashboard (for example 30 minutes). Paystack's API has no call to cancel or expire one transaction, so the provider has no `cancelCheckout` and core leaves the earlier checkout open. If the shopper pays both, the payment confirmed second is held as a duplicate for staff to review. The timeout is account-wide, so the plugin leaves it to you |
| Customer details | Paystack's page collects neither email nor address, so the provider leaves `collectsCustomerDetails` unset and DashCommerce's checkout asks for them before payment |
| Coupons | The shop's own coupons work: core applies the discount and Paystack is charged the total after it. Paystack's own coupon field on its page isn't used |
| Multi-vendor | Each vendor gets a Paystack subaccount, paid out to a bank or mobile money (M-PESA, Airtel and Telkom in Kenya; MTN, AirtelTigo and Vodafone in Ghana). Subaccounts are in the shop's own Paystack country, so the Vendors page only offers that country; the package works it out from the account's balance currency. Set it up on the Vendors page: choose the bank, look up the account holder's name, create the account. A retry reuses an active subaccount with the same account number and business name, since Paystack would otherwise create a second one. At checkout each vendor's exact share goes to their subaccount as a flat split, and the shop keeps the rest and pays Paystack's fee, as with Stripe Connect. Shares that take the whole amount are refused with a 409 the shopper can read, since the fee would have nothing to come from; so is a split Paystack refuses because the shop's share is smaller than its fee. `charge.success` reports what each party was paid, and core records it on the order |
| Subscriptions | One Paystack plan per subscription. Checkout creates a plan for the cart total (`POST /plan`) and initialises the first payment with it, so the plan code is the subscription's id in DashCommerce. Paystack charges each renewal itself. The first `charge.success` creates the order and the subscription; each later `charge.success` on the same plan is recorded as a paid invoice and extends the period, with no second order. Cancel, from the admin or the customer's subscription page, calls `POST /subscription/disable` with the subscription's code and email token. Core keeps both from Paystack's subscription events; until one has arrived, the provider looks the subscription up by plan (`GET /plan/:code`, then `GET /subscription?plan=<plan id>`). If Paystack refuses (a 4xx other than 401/403, for example a subscription already cancelled in the dashboard), the admin gets a 409 with Paystack's reason. Paystack has no cancel at period end: disabling stops future charges and the paid period stays, so the provider declares `subscriptionCancel: "period_end"` and a cancelled subscription shows as active until the end of the period paid for. `subscription.create` → active, `subscription.not_renew` → active and ending at period end, `invoice.payment_failed` → past due, `subscription.disable` → cancelled. Each event also carries the `SUB_…` code, which core keeps as `providerSubscriptionRef`, so an `invoice.payment_failed` that names only the subscription still finds it. Paystack sends no event id, so the event name, subscription code, invoice code and a fingerprint of the payload stand in: a redelivery is skipped, but the same event with a different payload (such as a new next payment date) is applied. Paystack's statuses map as `active` → active, `non-renewing` → active and ending, `attention` → past due, `completed` and `cancelled` → cancelled |
| Pay on their phone (counter) | `POST /transaction/initialize` for the exact sale total, with the reference `dc-<orderDraftId>`, the same draft metadata as online checkout and core's vendor split; its `authorization_url` is the page the counter shows as a QR code and shares. The usual `charge.success` webhook and `/transaction/verify` complete it. Any currency the provider takes (KES, NGN, GHS, ZAR, USD), with whichever channels the account has on for it |
| Counter sales with vendors | Pay on their phone sends the inline split as online checkout does, so a sale with a vendor's product is offered by link only. `/charge` takes no inline split (only a saved `split_code` or a single `subaccount`, per [the Charge API](https://paystack.com/docs/api/charge/)); saving a split per sale would leave split groups in the dashboard that Paystack can't delete, so the M-PESA prompt isn't offered for vendor products. Terminal payment requests take no split either. `charge.success` reports what each party was paid and core records it on the order, also when the counter's status check created the order first |
| Counter sales | Phone: `POST /charge` with `mobile_money: { phone, provider: "mpesa" }`, the reference `dc-<orderDraftId>` and `metadata.orderDraftId`, so the usual `charge.success` webhook and `/transaction/verify` complete it. Kenyan numbers are sent with the country code (`0712…` becomes `+254712…`). Paystack needs an email, so the shop email for walk-in sales (or else the seller's) is used when the customer gives none. Phone prompts take KES only for now; Ghana's networks each need their own provider code. Terminal: `POST /customer`, `POST /paymentrequest` (with `send_notification: false`), then `POST /terminal/:id/event` with `{ type: "invoice", action: "process", data: { id, reference: offline_reference } }`. The request carries `metadata.orderDraftId` (as a JSON string, which Paystack expects). The request code (`PRQ_…`) is the payment reference. `paymentrequest.success` becomes core's `charge.succeeded` for the draft (read from the metadata, or from the description the package writes), and core confirms it through `GET /paymentrequest/verify/:code`; the counter page's status check uses the same verify, whichever comes first. Paystack has no way to void a request already sent to a terminal (archiving one only stops it being verified), so a timed-out terminal sale is not cancelled at Paystack; core keeps checking it instead. Payment requests take NGN, GHS, ZAR and USD only, so terminals suit Nigeria, Ghana and South Africa; terminals come from `GET /terminal`, and core offers the method only when there is one. Refund a terminal sale in the Paystack dashboard: the provider refuses it rather than send Paystack a request code it can't refund |
| Free trials | Paystack applies a start date only to a subscription created by API, not to one started at checkout, so a trial starts with a card check. Checkout creates the plan as usual, then initialises a card-only payment for the check with no plan: KES 10, NGN 100, GHS 1, ZAR 5 or USD 2 (a trial in any other currency is refused at checkout). The plan code goes in the payment's `metadata.trialPlanCode`. When the check is paid, `startTrialSubscription` verifies it and calls `POST /subscription` with the customer, the plan, the card's authorisation and `start_date` at the trial's end, so Paystack's first charge is the plan amount on that date. A retry finds the subscription already on the plan instead of creating a second. A card whose authorisation isn't reusable (`authorization.reusable` false) can't start a trial: core refunds the check and cancels the order. Core then refunds the check with `POST /refund`. Paystack keeps its fee on a refund, so each trial costs the shop that fee (about KES 0.29 on a KES 10 card check at 2.9%). Paystack calls a subscription with a future start date `active` before its first charge, so `getSubscription` reports it as trialing while `payments_count` is 0 and the next payment is still to come. Cancel during the trial disables it, as for any Paystack subscription, and it stays trialing until the trial ends |
| Subscription limits | Intervals are Paystack's own: daily, weekly, monthly, every 3 months, every 6 months and yearly; any other interval is refused at checkout before Paystack is called. One subscription per order. No coupons on a subscription, since Paystack charges the plan amount for the first payment too. No resume: Paystack won't re-enable a subscription once it has been disabled ("Subscription has been cancelled, and cannot be reactivated"), so the provider has no `resumeSubscription` and core doesn't offer Resume; the customer subscribes again instead. No vendor splits, pausing or plan changes. Paystack's docs list NGN, GHS, ZAR and USD for plans; KES plans are accepted in test mode |

## Webhook signatures

Paystack documents two headers ([docs](https://paystack.com/docs/v2/developer-tools/integration/webhooks)):

| Header | Format | Keyed with | Replay window |
|---|---|---|---|
| `Paystack-Signature` (current) | `t=<unix>,v1=<whk_ key id>:<hex HMAC-SHA512 of "t." + raw body>`; two `v1` values while a secret is rotated, any match accepted | the whole `whsec_` signing secret | `t` must be within 300 seconds of the server clock |
| `x-paystack-signature` (deprecated) | hex HMAC-SHA512 of the raw body | the `sk_` secret key | none |

The provider checks each header with the key it is signed with:

- `Paystack-Signature` with a saved `whsec_` secret. When it is present and a `whsec_` is saved, its result is final, so a replay outside the 300-second window cannot pass on the legacy header sent with it.
- Otherwise `x-paystack-signature`, with an `sk_` secret key saved in either field: the Paystack key or the webhook secret.

Paystack does not always send both. In a test-mode run (November 2026) its deliveries carried only `x-paystack-signature`, on an account that had a `whsec_` secret. Those verify as long as an `sk_` key is saved. If your Paystack key is a restricted `rk_` key, save the `sk_` key as the webhook secret, or webhooks are refused with a 400 that says so. Paystack retries refused deliveries, so fixing the setting recovers them.

Prefer `whsec_` where Paystack sends `Paystack-Signature`: it adds the replay window. With only `x-paystack-signature`, a captured webhook can be replayed, but it cannot create a second order or an order Paystack's own records do not confirm.

Paystack sends no `charge.failed` webhook. A payment that fails or is abandoned leaves the checkout draft unpaid, and no order is created.

## Use

1. **Install** both packages:

   ```sh
   npm install @dashcommerce/core@^0.6.0 @dashcommerce/paystack
   ```

2. **Register the provider at runtime.** Import the package in a module the server loads before any request, such as `src/middleware.ts`:

   ```ts
   import "@dashcommerce/paystack"; // registers the "paystack" provider
   ```

   Importing it in `astro.config.mjs` is not enough: that file runs only at build time. Importing twice is harmless. If a different provider already holds the `paystack` id, the import throws instead of silently replacing it.

3. **Allow Paystack's API host:**

   ```ts
   emdash({ plugins: [dashcommerce({ allowedHosts: ["api.paystack.co"] })] });
   ```

4. **Choose Paystack and enter its keys** in Settings → Payment provider:

   | Field | Value |
   |---|---|
   | Secret or restricted key | best: a restricted key (`rk_test_…`) with only `transactions:write` and `disputes_refunds:write`; or the secret key (`sk_test_…`) |
   | Webhook signing secret | the `whsec_…` secret from Developers → API configuration, or the `sk_` secret key. With a restricted `rk_` key above, use the `sk_` key here unless your deliveries carry `Paystack-Signature` (see [Webhook signatures](#webhook-signatures)) |

   Save, then press **Test Paystack connection**. It makes one read-only call (verifying a reference that can't exist) and says whether Paystack accepts the key, in test or live mode, and whether it can read transactions.

   Under **How customers pay**, choose hosted (Paystack's page) or on your page (the Popup). Do not delete the `sk_` key from Paystack before your webhooks verify with `whsec_`: Paystack stops sending `x-paystack-signature` once it is gone.

5. **For on-page checkout, load the browser client** in your checkout page's client script, so Vite bundles it:

   ```astro
   <script>
     import "@dashcommerce/paystack/checkout-client";
   </script>
   ```

   If your site sends a Content-Security-Policy, allow `https://js.paystack.co` for scripts and Paystack's checkout frames.

6. **Set the webhook URL** in the Paystack dashboard, including `?provider=paystack`:

   ```
   https://<your-site>/_emdash/api/plugins/dashcommerce/checkout/webhook?provider=paystack
   ```

   Without the query, core picks the provider from the signature header. That works today, but the query keeps Paystack's webhooks going to Paystack even if another provider later uses a header with the same name.

## Develop

```sh
bun test           # unit tests, plus checkout → webhook → order through core's real routes
bun run typecheck
bun run build
```

The integration tests use a Paystack stand-in that only answers `verify` for references it issued. A provider that verifies by the wrong identifier fails there.
