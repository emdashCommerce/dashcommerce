# @dashcommerce/core

The e-commerce plugin for [EmDash CMS](https://github.com/emdash-cms/emdash).

[![npm](https://img.shields.io/npm/v/@dashcommerce/core?label=%40dashcommerce%2Fcore)](https://www.npmjs.com/package/@dashcommerce/core)

See the monorepo README for the full feature list and quick start, or [dashcommerce.dev/docs](https://dashcommerce.dev/docs) for guides. Live demo: [demo.dashcommerce.dev](https://demo.dashcommerce.dev).

## Package exports

| Entry | Context | Purpose |
|---|---|---|
| `.` | Vite / build time | Descriptor factory (`dashcommerce()`) — imported in `astro.config.mjs`. Side-effect-free. |
| `./sandbox` | Runtime server | `definePlugin({ hooks, routes })` loaded by the emdash runtime. Sandbox-safe. |
| `./admin` | Browser | React admin pages + dashboard widgets + field widgets. |
| `./astro` | Host SSR | `blockComponents` registry for Portable Text block renderers, and `storefrontCurrency(Astro.cookies)`: the cart's currency (from the `dashcommerce_currency` cookie that cart responses set), to pass as `currency` to `<ProductDetails>`, `<ProductCard>` and `<ProductGrid>`; and `await shopperCurrency(Astro.cookies)`, the same but falling back to the shop's default currency before the shopper has a cart, which is what listings should use so a first visit matches the currency picker. Pass the request too, `await shopperCurrency(Astro.cookies, Astro.request)`, so a first visit starts in the visitor's country's currency when the shop sets one under Settings → Starting currency by country (`settings:currencyByCountry`, for example `{ "KE": "KES" }`; the country comes from Cloudflare's `request.cf.country` or the `CF-IPCountry` header). New carts start in the same currency, and an existing cart keeps its own. `startingCurrency` and `visitorCountry` are exported for custom pages. Without a `currency` prop, the components and the product blocks use `shopperCurrency` themselves. Pages that use either vary by that cookie, so a page cache must too, and by `CF-IPCountry` as well once countries are mapped. |
| `./astro/components/*` | Host SSR | Storefront Astro components (`<ProductCard>`, `<CartSummary>`, `<SubscriptionPortal>`, `<VendorSettings>`, etc.). `<ProductCard>` shows "Out of stock" when the `stock_status` field says so, and also when a tracked product's live stock runs out (one `/stock` request per page after load; products that allow backorders don't opt in). Your own listing cards can do the same: put `data-dc-stock-id={stockCardId(product)}` on the card, render the badge with `data-dc-sold-out-badge` and `hidden` unless the field already says out of stock, and add `<LiveSoldOut />` once to the page (both from `./astro`). |
| `./astro/islands/*` | Host SSR + client | React islands (`CartDrawerIsland`, `CheckoutIsland`, etc.). |

## Install

Four steps to add DashCommerce to an existing EmDash + Astro site:

```sh
bun add @dashcommerce/core
```

Register the plugin in `astro.config.mjs`:

```ts
import { dashcommerce } from "@dashcommerce/core";

emdash({ plugins: [dashcommerce()] });
```

Merge the products collection + taxonomies into your seed file, then re-apply:

```sh
bunx dashcommerce-merge-seed
bun emdash seed --on-conflict=update
```

Open `/_emdash/admin/plugins/dashcommerce/settings` and paste your Stripe test keys.

**Want sample data?** Add `--with-demo-catalog` to the merge step to seed six demo products (one per product type) plus `product_category` and `product_tag` terms, so the admin isn't empty on first boot:

```sh
bunx dashcommerce-merge-seed --with-demo-catalog
bun emdash seed --on-conflict=update
```

Re-running is safe — existing products with matching ids are preserved. Swap or delete the demo entries any time from the Products admin.

For a fully-wired reference setup (seed data, storefront pages, Stripe keys), see [`@dashcommerce/starter`](../starter). Full walkthrough: [dashcommerce.dev/docs/getting-started](https://dashcommerce.dev/docs/getting-started).

## Other payment providers

Stripe is built in. A gateway package (for example `@dashcommerce/paystack`) registers its provider with `registerPaymentProvider` when it is imported. For a site:

1. **Import the package where the server runtime loads it before any request**, such as `src/middleware.ts`. Importing it in `astro.config.mjs` is not enough, because that file runs only at build time.
2. **Allow the provider's API host**, which is added to Stripe's hosts and never replaces them:

   ```ts
   emdash({ plugins: [dashcommerce({ allowedHosts: ["api.paystack.co"] })] });
   ```

3. **Choose the provider and enter its keys** in Settings → Payment provider. They are saved as `settings:<id>SecretKey` and `settings:<id>WebhookSecret` (plus `settings:<id>PublicKey` when the provider declares one), masked like Stripe's.
4. **Point the provider's webhooks** at `/_emdash/api/plugins/dashcommerce/checkout/webhook?provider=<id>`.

For provider authors, `PaymentProvider` can declare:

- `credentialFields`: the label, accepted prefixes and help text for the settings form. A `publicKey` field is shown only when declared, for on-page checkout that needs the browser key (Flutterwave Inline); `credentials.publicKey` carries the saved value.
- `webhookHeaders`: the headers that identify its webhooks, besides `x-<id>-signature`. `verifyWebhook` receives every request header, and `credentials` (the provider's saved secret key and webhook secret) for headers signed with the API key rather than the webhook secret.
- `checkoutStyles`: `["hosted", "on_page"]` to offer checkout over the store's page. `initCheckout` then returns `{ kind: "on_page", client }`, and the storefront hands `client` to the provider's browser client. `client` is public: `create-session` sends it to the browser as JSON, so put only what the browser needs in it (Paystack sends `{ accessCode }`), never a secret key or webhook secret.
- `checkConnection`: one read-only call with the saved keys, behind a "Test connection" button in Settings. Return `{ ok, message }`, with `ok: false` and a message the merchant can act on for a wrong or under-permitted key.
- `capabilities.splits`: core computes `allocations` (`vendorId`, `accountReference`, `amountMinor`) and `platformRemainderMinor` when the cart has vendor-owned items. A vendor's amount is what they are paid: their items less their part of the discounts, plus their shipping and tax, less the platform fee. The remainder is the platform's own lines and its fees. Vendors store their payout account under `paymentAccounts[providerId]`; the provider only routes the amounts core supplies.
- `capabilities.multiSellerCheckout`: whether one checkout can pay several sellers (more than one vendor, or a vendor and the store's own products). Missing means the same as `splits`. Where it is false, `cart/items` keeps a marketplace cart to one seller and answers 409 `one_seller_per_cart` for a line from another.
- `listPayoutBanks`, `resolvePayoutAccount`, `createPayoutAccount`: optional provider-managed payout onboarding. The Vendors page lists banks or mobile-money channels, verifies the account name when the provider supports it, and creates the account; core stores the masked result on the vendor. A provider that creates an active but unverified account (Paystack's `is_verified: false`) should return `verified: false`; core still accepts it for splits. A provider whose look-up only works in some countries lists them in `payoutVerificationCountries` (ISO-2 codes); elsewhere the form doesn't ask for a look-up and the account is saved unverified.
- `capabilities.splitRefunds`: set `false` when the provider cannot refund a split charge. Core then refuses the refund before calling the provider and points the merchant to its dashboard. Missing means yes (Stripe Connect), though vendor shares are not clawed back.
- `splitSettlement` on a `charge.succeeded` event: optional provider-reported per-account amounts, platform remainder and fee. Core stores it on `Order.providerSplits` for reconciliation; it never changes the shares core computed.
- `capabilities.subscriptions` plus optional `getSubscription`, `cancelSubscription` and `resumeSubscription`: core stores the provider's subscription/plan id from the first `charge.succeeded` that carries `subscription`, records later charges as invoices, and dispatches cancel/resume. Return `ProviderSubscriptionInfo`. A provider that cannot pause or change plans in place can omit those methods; core refuses the action with a readable error. When the provider refuses a cancel or resume (for example the subscription is already inactive there), throw `SubscriptionActionRefusedError` with the reason: `POST /admin/subscriptions/action` answers 409 with `{ error, code: "subscription_action_refused" }` instead of 500.
- `capabilities.subscriptionCancel` says when `cancelSubscription` ends a subscription. `period_end`: the customer keeps the period already paid for and is not charged again, so the admin offers only "Cancel at period end". Leave it out when cancelling is immediate: the admin then offers only "Cancel now". Stripe offers both.
- `parseWebhookEvent` may return `subscription.updated` for a cancellation or status change outside a charge. Core updates the local row and does not create an order. If the provider's own subscription id differs from the one core stores, send it as `providerSubscriptionRef`: core remembers it whenever an event carries both ids, and matches a later event that carries only the ref. A `providerSubscriptionToken` the provider needs to change the subscription later is kept on the row (never in admin or storefront responses), and core passes the ref and token back to `cancelSubscription` and `resumeSubscription`. An event that arrives before the first payment has created the subscription is kept for up to a week and applied when it does; the webhook still answers 200 with `{ orphan: true, held: true }`.
- `inPersonMethods`, `listTerminals` and `startInPersonPayment`: counter sales (see "Counter sales" below). Declare any of `"phone"` (a payment prompt on the customer's phone), `"terminal"` (a card terminal) and `"link"` (the provider's own payment page, opened on the customer's phone). `startInPersonPayment` gets `{ orderDraftId, amount, currency, customer: { email, phone? }, method, allocations?, platformRemainderMinor?, metadata?, returnUrl? }` and returns `{ paymentReference, status }`, plus `paymentUrl` (an https page on the provider) for `link`; `returnUrl` is where the provider's page sends the customer after paying. Core then asks `getPaymentStatus(paymentReference)` until the sale settles, so a counter provider must implement it. A `charge.succeeded` webhook for the payment must carry the same `paymentReference` and `orderDraftId`. `listTerminals` returns the account's terminals (`{ id, name }`). Optional: `inPersonCurrencies` limits a method to some currencies (for example `{ phone: ["KES"] }`), and `inPersonSplitMethods` lists the methods that can carry a vendor split (`allocations` and `platformRemainderMinor`, worked out as for online checkout).
- `cancelCheckout`: optional. Stop an earlier checkout that hasn't been paid, so pressing Pay again doesn't leave two payable. Core passes `{ checkoutReference, checkoutUrl?, orderDraftId }` (`checkoutUrl` is the hosted page `initCheckout` returned) and expects `{ status: "cancelled" | "paid" | "processing" }`: `cancelled` also for one already expired, cancelled or failed; `paid` or `processing` makes core refuse the new attempt. Throw an `Error` when the provider can't say; core logs a warning and goes on.
- Keep your own transaction fee on the platform (Paystack's `bearer_type: account`, Flutterwave's default) so each vendor receives exactly the share core computed.

## Live shipping rate providers

A sibling plugin (print-on-demand) can quote live rates for the cart items it owns. Import the package in the same server module as payment providers and call `registerShippingRateProvider` from `@dashcommerce/core/shipping-rate-provider`. Add the provider API host to `dashcommerce({ allowedHosts })`.

`POST /cart/shipping-methods`, `POST /cart/shipping-method` and checkout requote call `resolveShippingRates`. Merchant zone methods still apply to everything else. Mixed carts combine both. A provider timeout or error falls back to the merchant's own rates. Successful quotes are cached in KV (`shipquote:*`) for five minutes. Stores with no registered provider are unchanged.

Rates are quotes only. The order is created in DashCommerce; a POD plugin opens a draft at the provider after payment. See `docs/specs/shipping-rate-providers.md`.

`parseWebhookEvent` may return `refund.updated` to move a pending refund to `succeeded` or `failed`. A failed refund stops counting against its order: the refunded total, payment status and order status are worked out again, and stock the refund put back is taken back off.

`parseWebhookEvent` may return `dispute.updated` when a customer disputes a payment (`providerDisputeId`, `paymentReference`, `status` of `open`, `won` or `lost`, `amount` in minor units, `currency`, and `reason` and `dueAt` when known). Core records the dispute on the order paid through that provider, emails the store's admin users once when it first sees the dispute (amount, deadline, "answer it in your <provider> dashboard"; a dispute first seen already won or lost gets wording for that outcome), and counts a lost dispute like a refund, without emailing the customer. A lost dispute that later turns won stops counting: its refund row is marked failed and the order's totals and status are worked out again. When a lost dispute's order was split with vendors, core logs it and the admin order page says the vendor shares were not taken back; nothing is clawed back automatically. A dispute on a subscription renewal (stored as a subscription invoice, not an order) is recorded on that invoice and alerted with the customer's email, but not counted against any order. Stripe renewals are stored under the invoice id, so for a Stripe dispute with no matching order core asks Stripe which invoice the PaymentIntent paid: a renewal's dispute goes on that invoice, and a first payment's on the subscription's checkout order. When the alert email fails, the dispute stays marked `alertPending` and the webhook answers 500, so the provider's retry sends it. Give each dispute status change its own `providerEventId` so a repeat delivery is skipped but the next status is not. The Stripe adapter maps `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed`.

Event-level dedup skips a repeated delivery even if the first one failed, so a duplicate side effect never runs. The exception is a failure to confirm the payment with the provider (`getPaymentStatus` throwing or not reporting paid). That failure happens before any side effect, so the provider's retry is processed.

A hosted order doesn't wait on the webhook alone. While the thank-you page polls `orders/by-draft`, core asks the provider (`getPaymentStatus`, at most once every 10 seconds per checkout) whether the payment went through, checks the reference, amount and currency against the saved checkout, and records a paid one exactly as the webhook would: same order, stock, emails and subscription. Order creation claims the payment first (an `order-create:<paymentReference>` row in the webhook dedup log), so when the webhook and the return check arrive together only one creates the order and the other is answered as a duplicate. A claim left by a caller that died mid-way is taken over after two minutes. A mismatch or failed payment creates no order and is logged. Stripe still waits for its webhook.

Each press of Pay starts a new checkout attempt. Core first stops the shopper's earlier attempt where the provider allows it: it cancels the Stripe card form's PaymentIntent, and calls the provider's `cancelCheckout` for any other checkout (Stripe expires the Checkout Session; Flutterwave disables the payment link). Core keeps one `attempt:<sessionId>` record per cart session for this (the draft, provider, kind and reference, and the hosted page's URL), replaced by each attempt and deleted when that attempt's order is created, or when its Stripe Checkout Session ends without one (expired, a failed bank debit, or a subscription whose first payment is still on its way); it has no expiry. If the earlier attempt is paid or its payment is still going through, the new one is refused with 409 `earlier_payment_processing` ("Your earlier payment is still going through. Check your email for a receipt before paying again.", storefront text `checkout.earlierPaymentProcessing`), and no new payment, draft or stock hold is made. A cart that has become free (a coupon covering everything) goes through the same step before its free order is placed. If the provider can't be reached, or has no `cancelCheckout` (Paystack has no API to cancel one transaction), the new attempt goes ahead and the earlier one stays open at the provider. When an earlier attempt is paid after a later one from the same cart already was (a slow M-PESA prompt approved after the shopper paid again), its order goes on hold with `metadata.duplicateOfOrderId` naming the first order and no download links, and the admin order page links to that order. Stock is taken as usual, so a full refund with Restock items puts it back. Core keeps one `cart-paid:<sessionId>` record per cart session that has paid, and never removes them. On EmDash 1.x the check and the record are one compare-and-set write, so of two payments confirmed together only one becomes a normal order; on EmDash 0.37, which has no conditional writes, both can. Setting any paid on-hold order to Processing issues its download links if it has none yet.

A provider whose checkout can't start a free trial (Paystack applies a start date only to a subscription created by API) can still sell one by checking the card first. It declares `capabilities.subscriptionTrials: "card_check"`, `cardCheckAmounts` (minor units by currency, for the checkout's notice) and `startTrialSubscription`, and its `initCheckout` for a cart with a trial charges a small card check and returns `cardCheck: { amount }`. Core keeps the amount with the checkout. When the check is paid, `charge.succeeded` must match it, and core:

1. Creates the order for 0, as for a Stripe trial, with the check on `order.metadata.cardCheck`. The check is not revenue: it is not in the order's paid or refunded totals and makes no refund row.
2. Calls `startTrialSubscription` with the payment reference and the trial's end, and links what it returns as a trialing subscription. The first plan charge after the trial is an ordinary renewal: the subscription becomes active and the period starts at the trial's end.
3. Refunds the check (refund id `cardcheck-<orderId>`, so a retry can't refund twice).

Each step is recorded on the order and safe to repeat. If the provider can't start the subscription yet, the webhook answers 500 so the provider redelivers, the thank-you page shows the order with "We're still setting up your free trial", and the five-minute cron retries after 5, 15, then every 60 minutes. After three days core gives up: the subscription is marked failed, the check is refunded and the order page tells the merchant. If the card can't be charged again, the provider throws `TrialNotPossibleError`: the check is refunded, the order is cancelled with its stock put back and the shopper is told to try another card. A check refund still failing after three days is left for the merchant to make in the provider's dashboard. While a trial runs, an `active` status from the provider and a cancel at period end keep it trialing, since the provider may call a subscription with a future start date active. The order page shows the check, its refund and any of these alerts; the subscriptions page shows "Trial until …". The thank-you page's `order.freeTrial` gives the check, whether it was refunded, the trial's end, whether it started, and any message for the shopper.

If the provider can't take this cart and the shopper can change it (a coupon on a subscription the provider bills at a fixed amount, say), throw `CheckoutRefusedError` from `initCheckout` with a message for the shopper. Core answers `create-session` with a 409 and that message.

In `refund`, throw `RefundRefusedError` only when it's certain no refund was made: the provider answered refund create with a readable refusal (Paystack's minimum amount, a payment already refunded). Let anything unclear (a timeout, a 5xx, a rate limit, an unreadable answer) throw as a plain error: core then holds the order as unconfirmed (see "Refund outcomes"), which can't refund twice. Before creating a refund, return the one already made for `refundRequestId`, so a retry settles an unconfirmed refund. Core recognises `RefundRefusedError` by its `code`, so a package bundled with its own copy of core works.

If the provider refuses the cart's currency (an account not enabled for it, say), throw `CurrencyNotSupportedError` from `initCheckout`. Core answers `create-session` with a 400 that tells the customer to choose another currency, instead of a 500.

## Seed merge CLI

`@dashcommerce/core` ships a `dashcommerce-merge-seed` binary (on your `PATH` via `node_modules/.bin`). It writes the `products` collection and `product_category` / `product_tag` taxonomies into your EmDash `seed.json`, replacing any prior DashCommerce entries by slug / name. Unrelated keys in the seed file (settings, content, menus, other collections) are left intact.

```sh
# Typical one-liner after emdash init (fresh DB)
bunx dashcommerce-merge-seed && bun emdash seed --on-conflict=update
```

Or add to `package.json`:

```json
"scripts": {
  "bootstrap": "dashcommerce-merge-seed && bun emdash seed --on-conflict=update"
}
```

Why `--on-conflict=update`? On a first run it's a no-op, but subsequent runs (after a DashCommerce release that tweaks the `products` schema) need it to update the collection in place rather than skipping it.

Options: `--seed <path>` (override file), `--cwd <dir>`, `--with-demo-catalog` (append 6 demo products + curated taxonomy terms). When `--seed` is omitted the CLI uses the same default resolution as `emdash seed`: `.emdash/seed.json` if present, otherwise `package.json` → `emdash.seed`.

Prefer to assemble the seed in TypeScript? Import `mergeDashCommerceSeed(seedObject, { withDemoCatalog })` from the package root — same dedupe rules as the CLI. The demo catalog is also exported directly as `DEMO_PRODUCTS`, `DEMO_PRODUCT_CATEGORY_TERMS`, and `DEMO_PRODUCT_TAG_TERMS` for cherry-picking.

## Runtime surface

### Public routes (storefront)

All paths mount under `/_emdash/api/plugins/dashcommerce/`.

```
GET    /cart                              Current cart (creates if missing; re-runs recalculate)
POST   /cart/items                        Add line item
PATCH  /cart/item?lineId={id}             Update qty
DELETE /cart/item?lineId={id}             Remove line
DELETE /cart/clear                        Empty cart (keeps session)
POST   /cart/currency                     Switch currency (empty cart only)
POST   /cart/coupon                       Apply coupon
DELETE /cart/coupon/remove?code={code}    Remove coupon
POST   /cart/shipping-location            Set country + region + postal (hosted checkout pre-flight)
GET    /cart/shipping-regions             Regions the shipping zones name, by country
POST   /cart/shipping-address             Full address (embedded checkout)
POST   /cart/contact                      Email + billing address
POST   /cart/shipping-methods             List rates for current ship-to (merchant methods plus any registered live providers)
POST   /cart/shipping-method              Choose method id
GET    /cart/restore?token={t}            Abandoned-cart recovery link

POST   /checkout/create-intent            Embedded Elements: create PaymentIntent
POST   /checkout/create-session           Hosted Checkout: create Checkout Session
                                          (`payOnDelivery: true` places the order unpaid, if the shipping method allows it)
GET    /checkout/mode                     Which mode is active (hosted | embedded)
POST   /checkout/webhook                  Stripe webhook sink (signature-verified)

GET    /orders/by-draft?id={draftId}      Poll order status after checkout

GET    /downloads/serve?token={t}         Signed-URL download delivery

GET    /products/variants?productId={id}  Active variants for the product-page picker

GET    /reviews/list?productId={id}       Paginated reviews
POST   /reviews/item                      Submit a review (moderation queue)

GET    /config-check                      Read-only health check (Stripe keys present, etc.)

GET    /extension/orders/item?id=         Authorised extension: order + items
GET    /extension/orders?since=           Authorised extension: orders changed since
GET    /extension/events?since=           Authorised extension: outbox (order.paid/cancelled/refunded)
GET    /extension/products/variants       Authorised extension: product variants
POST   /extension/orders/fulfill          Authorised extension: mark fulfilled (tracking, emails)

GET    /stock?ids={id,id}                 Live on-hand for product cards (plugin `stock_levels`, not published `stock_quantity`); `variants` lists active variants that track stock, `untrackedVariants` counts the ones that don't (when any)

GET    /vendor/settings                   A vendor's own settings (token in the `X-Vendor-Token` header)
POST   /vendor/settings/shipping-rules    Replace their shipping rules `{ shippingRules }`
POST   /vendor/settings/coupons           Create a coupon they own
POST   /vendor/settings/coupon-status     Switch one of their coupons `{ id, status }`
POST   /vendor/settings/payout-country    Choose their payout country `{ payoutCountry }`, before a payout account exists
POST   /vendor/settings/onboarding-link   Stripe Connect only: a Stripe onboarding link `{}`
```

### Vendor settings link

Vendors have no login. An Admin sends a vendor a link with `POST /admin/vendors/settings-link` `{ vendorId }`, which answers `{ url, expiresAt, emailed }` and emails the link to the vendor when a mail transport exists. The link is `{site url}/vendor/settings#token=…`: the token sits in the URL fragment, which browsers do not send, and the page passes it to the `/vendor/settings` routes in the `X-Vendor-Token` header. The routes never read it from the query string or the body.

The token names one vendor, is signed like the download and cart-restore tokens, and lasts 7 days. Sending a vendor a new link ends every link sent to them before, so that is also how to cut off a link that went astray. A suspended vendor's link is refused until they are unsuspended. Every refused token gets the same 401.

Each route acts on the vendor in the token and no other: a vendor id in the request is ignored, another seller's coupon answers 404 like one that does not exist, and `GET /vendor/settings` returns the vendor's name, payout country, whether they have a payout account, why they cannot sell (`sellBlock`), their shipping rules and coupons, the store's currencies and the countries the provider pays in. It never returns account references, other vendors or settings. `onboarding-link` works on Stripe Connect only; with another provider the store adds the vendor's payout account on the Vendors page.

**The page.** The link opens `/vendor/settings` on your site, so a marketplace store needs that page. Mount the `<VendorSettings>` component on it; it takes no props:

```astro
---
// src/pages/vendor/settings.astro
import VendorSettings from "@dashcommerce/core/astro/components/VendorSettings.astro";
---
<VendorSettings />
```

Put it inside your own layout, and keep the path: the link and the way back from Stripe's payout onboarding both point at `/vendor/settings`. The page shows the vendor whether they can sell, their payout country and payout setup, their shipping rules and their coupons. It reads the token from the URL fragment in the browser, keeps it in `sessionStorage` for that tab (the way back from Stripe carries no token), takes it out of the address bar at once, and sends it only in the `X-Vendor-Token` header to the routes above, without cookies. Without a valid token it shows one message asking the vendor to get a new link from the store. Nothing about the vendor is rendered on the server, so the page can be static; keep it out of search engines (`<meta name="robots" content="noindex">`) and do not load third-party scripts on it, because a script on the page can read the token.

An Admin sends the link from the Vendors page (**Settings link** on the vendor's row), which shows the link to copy, when it expires and whether it was emailed.

### Stripe webhooks

On a live store, core needs a webhook destination in Stripe. In the Stripe dashboard, under Developers → Webhooks, add a destination for **your account** with this URL:

```
https://<your-store>/_emdash/api/plugins/dashcommerce/checkout/webhook
```

Turn on these events. Stripe sends only the ones you choose, and core can't tell when one is missing.

| Events | What core does with them |
|---|---|
| `payment_intent.succeeded` | Creates the order for a payment made in the card form |
| `payment_intent.payment_failed`, `payment_intent.canceled` | Releases the stock held for that payment |
| `checkout.session.completed` | Creates the order for a payment made on Stripe's hosted page |
| `checkout.session.async_payment_succeeded` | Creates the order when a slower payment, such as a bank debit, arrives |
| `checkout.session.async_payment_failed`, `checkout.session.expired` | Releases the held stock and lets the shopper pay again. Without `async_payment_failed`, a shopper whose bank debit failed can't pay again from the same cart |
| `charge.refunded` | Records a refund made in Stripe on its order |
| `refund.created`, `refund.updated`, `refund.failed` | Records refunds of subscription payments |
| `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed` | Records a dispute on its order and alerts the store |
| `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed` | Keeps the subscription's status up to date |
| `invoice.paid`, `invoice.payment_failed` | Records subscription payments, and sends the renewal and failed payment emails |

Choose `invoice.paid` or `invoice.payment_succeeded`, not both: core treats them the same.

Copy the destination's `whsec_…` signing secret into Settings → Payment provider → **Stripe webhook secret**. A marketplace also needs the second destination below.

### Stripe Connect webhooks

Stripe sends events about a vendor's connected account (`account.updated` when they finish onboarding, `payout.*` for their payout emails) only to a **Connected accounts** destination, which has its own signing secret. In the Stripe dashboard, under Developers → Webhooks, add a destination with **Events from: Connected accounts**, the events `account.updated`, `payout.paid`, `payout.failed`, `payout.canceled` and `payout.updated`, and the same URL as your main destination (`/_emdash/api/plugins/dashcommerce/checkout/webhook`). Paste its `whsec_…` into Settings → Multi-vendor → **Connected accounts webhook secret** (shown while the marketplace is on). The webhook accepts an event that either secret verifies. On the Connect secret it acts only on `account.updated` about the account the event came from and on `payout.*`, and answers 200 to anything else without acting on it, because a vendor can cause events on their own account. Without it, a vendor's status changes only when an Admin presses **Refresh** on their row on the Vendors page, and the Vendors page says so.

### Native checkout with precalculated tax

A trusted integration that has already calculated tax can import
`withPrecalculatedTax` and the `PrecalculatedTax` type from
`@dashcommerce/core/sandbox`. After verifying the cart belongs to the
integration, wrap the route context when it establishes the inclusive-tax mode
or refreshes the quote, passing the quote's inclusive tax amount, rate, and
optional label:

```ts
withPrecalculatedTax(ctx, {
  amount: { currency: "KES", amount: 15000 },
  rate: 10,
  label: "VAT",
});
```

The amount is in the currency's minor units and must match the cart currency;
`rate` is a percentage (for example, `10` for 10%). The first trusted call
stores the inclusive-tax mode and rate with the cart. Later storefront reads,
mutations, and checkout calls retain that mode even when they do not use this
wrapper; DashCommerce recalculates the included amount from the stored rate as
the gross cart total changes. Pass a fresh amount when the integration has
recalculated the quote.

DashCommerce records it in the cart's `taxTotal` and `taxLines`, and carries
those fields to the order. Because the tax is already included in the supplied
prices, it is reported but not added again to the cart or payment total. Cart,
checkout, and receipt summaries label it as included.
The supplied tax amount must not exceed the discounted gross cart total.

A tax breakdown is required. Calling the wrapper without one would suppress
store tax without recording the tax included in the quote.

The wrapper does not change stored tax settings or accept a flag from
storefront requests. DashCommerce still validates and reprices the cart, binds
the exact total to the draft, and settles the order.

### Prices that include tax

Many shops list prices and shipping charges that already include tax (GST, VAT).
Turn on **Prices include tax** on the Tax page (or set `settings:pricesIncludeTax`
to `true`) and DashCommerce takes the tax out of the price instead of adding it:

- The shopper pays the listed prices and shipping charge. The total does not move
  when an address is added or the tax table changes.
- The tax inside the price comes from the same flat rate or tax table as before,
  and is shown on the cart, checkout, order and receipt as included. (The
  thank-you page shows only the total; it does not list tax.)
- Tax is worked out on the discounted total and rounded once, half up, in exact
  decimal arithmetic (a 2.4% rate is 2.4, not a binary float). With several table
  rates the tax is shared between them so the lines add up exactly; equal
  remainders go to the earlier rate. A matched rate whose share rounds to nothing
  keeps a zero line, as in exclusive mode.
- Shipping is part of the price. A table rate taxes the shipping charge when its
  own **Applies to shipping** flag is on, or when **Apply tax to shipping** is on
  for the whole shop (then every rate taxes it). The flat rate follows the
  shop-wide setting. Goods and freight are priced on separate bases, so a goods-only
  5% and a 10% on both are each taken from the right amount.
- Hosted checkout is sent the listed total with no separate tax line, so the
  gateway takes the same amount the cart shows. Refunds work on the amount paid.
- Checkout freezes the tax policy (mode, rates, shipping setting) into the draft.
  When the order is created, its tax lines are worked out from the final address
  (which may first arrive at the gateway, or differ from the one the shopper
  started with) using that frozen policy, so later edits to settings or the tax
  table cannot change a sale. An address with no matching rate gives no tax. The
  amount charged never moves.
- Discounts come off the goods first and any excess off the shipping charge, so
  tax is never more than what is paid.
- It works with the flat and table tax modes. It cannot be combined with Stripe
  Tax: checkout refuses with `prices_include_tax_unsupported` rather than let
  Stripe add tax on top of the listed price.
- With the setting off (the default), tax is added on top as before.
- A trusted integration using `withPrecalculatedTax` still takes precedence for
  its own carts, including a fresh quote supplied at checkout, embedded or hosted.
  Trusted quotes behave exactly as in #142: the first trusted call saves the quote
  on the cart (a trusted read included), and later reads, edits and checkout keep
  it. A trusted quote also replaces the shop's own marker when its numbers happen to
  be the same. Cart reads and edits keep their existing read-modify-write behaviour,
  so the existing limits on overlapping calls are unchanged.

Limits:

- Every cart line is in the standard tax class today, so a cart mixing taxed and
  tax-free (zero-rated) products is not modelled: all lines are taxed at the matched
  rates.
- The tax is rounded once on the whole sale, not per line, so per-line tax added up
  by hand can differ from the order's tax by a cent or two. The price never differs.
- `compound` keeps its existing meaning (a compound rate is charged on the price
  plus the compound taxes before it, not on earlier non-compound taxes).
- Refunds are amount-based and carry no tax split.

### Admin-gated routes

Same prefix, gated by emdash's admin auth:

```
GET    /admin/settings                    Read all settings:* keys
POST   /admin/settings                    Write (validated via schema)
POST   /admin/stripe/ping                 Live-key sanity check
POST   /admin/payments/check-connection   Same check for another provider ({ providerId })
GET    /admin/orders, /admin/orders/:id   Order list + detail
POST   /admin/orders/:id/refund           Full or partial refund
PATCH  /admin/orders/:id/status           Transition order status (triggers review-request etc.)
POST   /admin/stock/set                   Set live on-hand for a product or variant `{ productId, variantId?, quantity }`
GET    /admin/customers …                 Customer CRUD
GET    /admin/reports/revenue             Range-sliced revenue with comparison
GET    /admin/reports/top-products        Best sellers by qty or revenue
GET    /admin/reports/top-customers       Lifetime-value leaderboard
GET    /admin/reports/mrr                 Active subscription MRR by currency
… plus coupons, vendors, shipping zones/methods, tax rates, subscriptions, reviews moderation, menu, customer-portal-session
```

### Hooks

- `content:beforeSave` on the `products` collection — field validation (price map, variants, stock, shipping class)
- `cron` — stock-lock sweep (5 min), abandoned-cart reminders (hourly), subscription renewals dry-check
- `plugin:install` — seed default settings (`taxMode=flat`, currencies, download TTLs, etc.)
- `plugin:activate` — re-assert cron schedules on first install and when the plugin is re-enabled. EmDash 1.7 does not run this again on later boots of an already-installed plugin.

### Plugin storage collections

25 collections declared in [`storage-collections.ts`](./src/storage-collections.ts):

```
orders · order_items · refunds · refund_dispatches · abandoned_cart_reminders
customers · customer_addresses · product_variants
coupons · coupon_usage · shipping_zones · shipping_methods · shipping_classes
tax_rates · subscriptions · subscription_invoices · reviews · review_summaries
vendors · vendor_payouts · inventory_ledger · stock_levels · download_grants
stripe_events · integration_events
```

Plus one *content* collection declared by the host via `defineProductsCollection()`:

```
products  (lives on host content, not plugin storage — emdash restriction)
```

### Upgrading to 0.6.x

`stripe_events` gained `uniqueIndexes: ["stripeEventId"]` in 0.6.0. Stores that ran Stripe webhooks before that, and had retries, can have duplicate `stripeEventId` rows in `_plugin_storage`.

EmDash 1.7.1 creates those unique indexes before any non-GET plugin route. If creation fails (`could not create unique index`), every write - including `POST /cart/items` - answers HTTP 503 `{ "success": false, "error": { "code": "STORAGE_INDEXES_NOT_READY", "message": "Plugin storage indexes are not ready" } }`. `plugin:activate` does not run on an already-installed plugin, so DashCommerce cannot delete the duplicates itself.

Deduplicate, then retry a cart write (or wait for EmDash's next scheduled index sync). Substitute your plugin id if you registered DashCommerce with a custom `id` instead of `dashcommerce`.

Postgres:

```sql
DELETE FROM _plugin_storage AS dup
WHERE plugin_id = 'dashcommerce'
  AND collection = 'stripe_events'
  AND EXISTS (
    SELECT 1 FROM _plugin_storage AS keep
    WHERE keep.plugin_id = dup.plugin_id
      AND keep.collection = dup.collection
      AND (keep.data)::jsonb->>'stripeEventId' = (dup.data)::jsonb->>'stripeEventId'
      AND (keep.created_at, keep.id) < (dup.created_at, dup.id)
  );
```

SQLite / D1:

```sql
DELETE FROM _plugin_storage
WHERE plugin_id = 'dashcommerce'
  AND collection = 'stripe_events'
  AND rowid NOT IN (
    SELECT MIN(rowid)
    FROM _plugin_storage
    WHERE plugin_id = 'dashcommerce' AND collection = 'stripe_events'
    GROUP BY json_extract(data, '$.stripeEventId')
  );
```

The statement keeps the earliest row for each event id (the first delivery) and drops later retries.

### KV namespaces

Prefixes `ctx.kv` uses under the hood:

```
settings:*                  plugin configuration (tax mode, currencies, Stripe keys, etc.)
cart:{sessionId}            active carts (30-day TTL via cookie)
lock:{productId}:{variant}  stock soft-locks during checkout
abandoned:{sessionId}       abandoned-cart marker (sent / not sent)
email-throttle:{category}:* per-customer email de-duplication keys
shipquote:{sha256}          live shipping quote cache (5 min)
```

## Admin surface

React pages served at `/_emdash/admin/plugins/dashcommerce/*`:

- Orders (list, detail, refund, status transitions, online or counter filter)
- Counter sale (sell in person: phone prompt, Pay on their phone, or card terminal; off until an admin turns it on)
- Customers (list, detail, order history)
- Coupons (CRUD + usage reports)
- Variants (sizes, colours and other option combinations on a product)
- Shipping (zones + methods + classes)
- Tax (mode + flat rate + rate table + Stripe Tax status). In the rate table, rates at different priorities add up; at the same priority only the most specific match applies (postcode, then region, then country)
- Subscriptions (list, detail, pause/resume, invoice history)
- Reviews (moderation queue, bulk approve/reject)
- Vendors (invite, onboarding status, whether each vendor is selling and why not, shipping rules, settings link, payout history)
- Menus (storefront nav editor, nested up to 4 levels)
- Reports (revenue + top products + top customers + MRR)
- Appearance (storefront skins: activate, preview, upload, delete)
- Storefront text (merchant-editable copy for shopper-facing chrome)
- Settings (all `settings:*` keys with per-key validation)
- Dashboard widgets: Revenue, Low Stock, Recent Orders, Pending Reviews, Failed Renewals

Editors run the shop day to day; refunds and payment settings are for EmDash Admins only.

EmDash refuses a private plugin route to anyone without the route's `permission`, and a route that declares none needs `plugins:manage`, which only Admins hold. The admin routes behind the Orders, Customers, Coupons, Variants, Shipping, Tax, Subscriptions, Reviews, Vendors, Reports and Settings pages, and the dashboard widgets, declare `plugins:read` (Editors and up), the permission EmDash's admin uses to show plugins and their pages. EmDash checks one permission per route, not per method, so DashCommerce checks the caller's role (`ctx.user.role`) itself on the money actions:

- `POST /admin/orders/refund` — 403 "Only an admin can issue refunds."
- `POST /admin/settings` with the payment provider, checkout mode, Stripe keys or a provider's keys — 403 "Only an admin can change payment settings." Other settings save as before.
- `POST /admin/settings` with the marketplace switch (`connectEnabled`), the platform fee (`connectPlatformFeePercent`) or the Connected accounts webhook secret (`stripeConnectWebhookSecret`) — 403 "Only an admin can change vendor payout settings."
- `POST /admin/settings` with counter sales on or off, the counter's idle time or the shop email for walk-in sales — 403 "Only an admin can change counter sale settings."
- `POST /admin/orders/status` to Refunded or Partially refunded — 403 "Only an admin can mark an order refunded." A refunded status should come from a real refund; an admin can still set one by hand for a refund made in the provider's dashboard. The order page hides those two statuses from non-admins.
- `POST /admin/stripe/ping` and `POST /admin/payments/check-connection` — admin-only, since only an admin can set the keys they test.
- `POST /admin/subscriptions/action` (cancel, resume) — 403 "Only an admin can change a subscription."
- Vendor payout changes: `POST`/`PATCH /admin/vendors/item`, `/admin/vendors/onboard-link`, `/admin/vendors/payout-account` and its `/resolve` — 403 "Only an admin can manage vendor payouts." Listing vendors stays open.
- Coupon owners: `POST /admin/coupons` or `/admin/coupons/item` with a vendor as the coupon's owner (`vendorId`), and any edit or `DELETE` of a coupon a vendor owns — 403 "Only an admin can set a coupon's owner or change a vendor's coupon." The store's own coupons stay open to Editors.

Editors can still change things that affect what customers pay: they create and edit coupons, shipping rates and tax rates, change the tax mode, flat tax rate and currencies in Settings, and set an order to processing, on hold, completed or cancelled. None of these moves money at the provider; cancelling changes the order's status only. `POST /admin/stock/set` writes live on-hand in `stock_levels` plus a ledger entry. Publishing the same `stock_quantity` again is a no-op in EmDash, so this is how a merchant restocks back to the published baseline.

Routes that are Admin-only throughout declare no permission, so EmDash refuses Editors before DashCommerce runs: `/admin/orders/refund`, `/admin/subscriptions/action`, `/admin/vendors/onboard-link`, `/admin/vendors/settings-link`, `/admin/vendors/payout-account` and its `/resolve`, `/admin/vendors/refresh`, `/admin/vendors/payouts`, `/admin/stripe/ping` and `/admin/payments/check-connection`. EmDash 0.37 has no route permissions, so there only Admins reach any admin route.

A call with no signed-in user is refused. The order detail and settings responses carry `canRefund` and `_canManagePayments`, so the admin shows non-admins a short note instead of the refund form and greys out the payment cards.

The admin follows the EmDash admin's light or dark mode: its colours come from EmDash's theme tokens, with light fallbacks for hosts without them. It uses CSS `color-mix()`, so it needs a browser from 2023 or later (Chrome 111, Safari 16.2, Firefox 113).

To restyle it, set any of these CSS variables in your admin: `--dc-card-bg`, `--dc-card-fg`, `--dc-text-muted`, `--dc-text-subtle`, `--dc-label`, `--dc-input-bg`, `--dc-input-fg`, `--dc-border`, `--dc-hairline`. Status badges, destructive buttons, dialog backdrops and shadows use fixed colours that read the same in both modes.

### Counter sales

Counter sales are **off until an admin turns them on** (Settings → Counter sales → "Turn on counter sales"; `settings:counterSalesEnabled`). While off, every counter route answers 404. Counter sale is always in the sidebar, because EmDash's sidebar can't hide an entry at runtime; while off, the page says so and points to Settings. Only Admins can turn it on or change its settings.

The **Counter sale** page sells in person from the same products and stock as the shop. Staff find products, then choose how the customer pays: a prompt on the customer's phone, **Pay on their phone**, or a card terminal when the provider lists one. Only methods the provider declares for the sale's currency are offered. Stock is held while the customer pays (one hold per staff member, 15 minutes at most). The page checks `admin/counter/status` every 3 seconds and shows "Paid. Order 1042", or "Cancelled or declined" / "Timed out" (after 5 minutes) with a Retry button; a failed or timed-out sale releases the stock.

**Pay on their phone** shows the provider's own payment page (with whatever channels the shop has turned on there: card, bank transfer, mobile money and so on) as a QR code for the customer to scan. The QR code is drawn by the page itself (`src/admin/qr.ts`), with no outside service. Staff can also tap **Share on WhatsApp** (a `wa.me` link with the message filled in, to the customer's number when one with a country code was typed, or a local number in the shop's country), **Send by SMS** (an `sms:` link) or **Copy link**; nothing is sent until staff tap send in their own app. When staff enter the customer's email, the link is emailed with the shop's EmDash email. The message holds only the total, the shop's name and the link. The link is shown only while the sale waits; a customer who pays after the time-out still gets their order. A card declined on the provider's page doesn't end the sale, since the customer can try again there.

**Vendors' products** can be sold by the methods the provider lists in `inPersonSplitMethods`. Core works out each vendor's share exactly as for online checkout and the provider sends it with the payment. A sale with a vendor's product is offered only those methods; where none applies it is refused with "sell it online", and the product list leaves vendors' products out. The provider's own record of the split is saved on the order from its webhook, as for online orders, also when the status check created the order first.

The order is created through the same path as an online order (stock, coupons, receipt email), from the signed webhook or from the status check, whichever confirms first. The status check uses the hosted-return verification above: it asks the provider, checks the reference, amount and currency against the sale, and claims the payment before creating the order, so the two paths never make two orders. A mismatch creates no order and is logged. If the customer still pays after a time-out, the order is still created; the page keeps checking a failed terminal sale (a card can be tapped late), warns before "New sale" drops a sale that may still be paid, and Retry sends `retryOf`: the route refuses with 409 if the earlier attempt was paid or is still waiting.

The customer's email and phone are optional. With an email, the order, the customer record and the receipt use it. Without one, the order goes to a shared walk-in customer (`walk-in@counter.invalid`, which keeps no phone number) and no receipt is sent. The provider still needs an email to take the payment: the shop email for walk-in sales from Settings (`settings:storeEmail`) is used, or else the seller's own. Every counter screen says a sale is paid only when the screen says **Paid**, never because of a customer's SMS or screenshot. After a set time without use (15 minutes by default, 1 to 240, `settings:counterIdleMinutes`) the page clears the sale on screen and closes the counter; a payment already started still becomes an order.

Orders carry `channel: "in_person"`, `soldBy` (the seller's EmDash user id) and `soldByName`; the order page shows "Counter sale by …" and `GET /admin/orders?channel=in_person` (or `online`) filters by it. Subscription products are sold online only for now, and the product list covers simple prices (not variant pickers).

```
GET    /admin/counter/setup               Provider, methods, splitMethods, terminals, currency, currencies, country, idleMinutes
GET    /admin/counter/products?q=         Products priced in the sale's currency (vendor: true on a vendor's)
POST   /admin/counter/sale                { lines, method, customerEmail?, customerPhone?, currency?, retryOf? }
                                          method: { type: "phone", phone } | { type: "terminal", terminalId } | { type: "link" }
GET    /admin/counter/status?draft={id}   pending (paymentUrl for a link) | paid (orderNumber) | failed (declined | timed_out)
```

Field widgets (for use in any collection via `widget: "dashcommerce:<name>"`):

- `vendor-select` — picks a vendor from `vendors` storage
- `price-map` — multi-currency price input, respects `settings:enabledCurrencies`

Portable Text blocks (for any rich-text field):

- `product-embed` — single product card by slug
- `product-grid` — N products from a category slug
- `review-quote` — inline quote of an approved review

### Refund outcomes

`POST /admin/orders/refund` answers one of three ways:

| Outcome | HTTP | Body | When |
|---|---|---|---|
| Recorded | 200 | `{ refund }` | The provider returned a refund: `succeeded`, `pending` or `failed` |
| Refused | 422 | `{ error: { code: "REFUND_REFUSED", message } }` | Nothing was refunded: core's own checks stopped it (over the balance, wrong currency, no payment reference, a split the provider can't refund, provider not configured), or the provider clearly refused |
| Unconfirmed | 409 | `{ error: { code: "REFUND_UNCONFIRMED", message, refundRequestId, amount, currency, reason?, restock? } }` | Anything else: a timeout, a provider 5xx, an unreadable answer, a failure after the provider answered |

Bad input (no amount or currency, a malformed `refundRequestId`) stays 400, and an unknown order 404.

After a 409, core holds the order (`refund-unconfirmed:<orderId>` in KV) until the same `refundRequestId` ends recorded or refused. While it's held, any other refund for that order, or the same id with another amount or currency, gets the same 409 and no provider call. The order detail returns the hold as `unconfirmedRefund` (or `null`), so the admin's refund card stays locked to it after a reload, in another tab, or for another admin, and offers "Check refund status", which resends the same request id. If the refund can never be settled (the provider keeps failing, or its answer can't be checked again), an admin can press "Discard hold" after checking the provider's dashboard. `POST admin/orders/refund-hold/discard?id=<orderId>` with the held `refundRequestId` ends the hold; it refunds nothing and undoes nothing, and a different held refund is left in place with a 409 naming it. Each provider finds a refund it already made for that id rather than make another: Paystack by the tag in its merchant note, Stripe by `metadata.refundRequestId` (its Idempotency-Key lasts only 24 hours), Flutterwave by its tag and dispatch reservation.

If the provider's refund webhook records the refund before the retry (Stripe's `charge.refunded`), the retry finds that row and returns it without counting the refund twice. The webhook can't know whether the admin asked for Restock, so when the retry asked for it, the stock goes back then, once. The two limits are an unconfirmed Stripe refund made before refunds carried `metadata.refundRequestId`, which is matched by its Stripe refund id instead, and two different refunds submitted at the same instant: the hold is written only after an unclear answer, so both can reach the provider.

## Skins

A skin restyles the storefront (colours, type, radius, small styling details) at runtime, with no rebuild. It is one CSS file plus a `dashcommerce-skin.json` manifest; see [docs/specs/templates-and-skins.md](../../docs/specs/templates-and-skins.md) §3–4 for the token contract and the rules.

**Activate a built-in skin.** Core ships Calm shelf (`calm`), Bold blocks (`bold`) and Dark precision (`precision`). In the admin, open **Appearance** and click **Activate** on a skin; **Use default look** goes back to the template's own design. The choice is the `storefrontSkin` setting (`""` is the default look), so it can also be set with `POST /admin/settings` `{ "storefrontSkin": "calm" }` or `POST /admin/skins/activate` `{ "id": "calm" }`. Changing skins is for Admins only.

**Colour schemes.** Each built-in skin (and any upload whose manifest includes `colors` + `schemes`) can be restyled from Appearance: pick a named scheme, or set brand colours per token. The JSON shape is the v2 sidecar (`{ colors: [{ token, label, default }], schemes: [{ id, name, values }] }`); scheme id `default` is the skin's own look, so existing stores do not change until the merchant saves a scheme or override. Saved as `storefrontSkinColors` via `POST /admin/skins/colors`. `SkinHead` then emits a small `html[data-skin="<id>"]{--token:…}` block after the skin CSS (hex / rgb / hsl only). Old skins without these fields still validate.

**Customisation options.** A skin zip may declare `options` on `dashcommerce-skin.json` (`select` or `toggle`, each with an optional `data-*` attribute and/or CSS token). Appearance renders those controls automatically from the manifest; saved values live in `storefrontSkinOptions` via `POST /admin/skins/options`. `SkinHead` emits the tokens and sets any missing `data-*` attributes on `<html>`, so a template that already renders `<SkinHead />` does not need an npm update when a skin adds options. Skins that omit `options` stay valid.

**Upload a skin.** On **Appearance**, choose a skin `.zip` (its `dashcommerce-skin.json` and CSS, optionally in one folder) or pick the manifest and CSS file together. The upload is checked with the same rules as `docs/specs/tools/check-skin.mjs`: every selector scoped under `html[data-skin="<id>"]`, every required token set, CSS at most 40 KB and manifest at most 16 KB, no `@import`, `@font-face`, external `url()` or `</style>`, no hiding core components or the merchant's hero media, and a `prefers-reduced-motion` block for animations. Errors are listed on the page and nothing is saved. A valid skin is parsed and re-serialised with postcss and only that text is stored (`skins` storage collection) and served, from `GET /_emdash/api/plugins/dashcommerce/skins/css?id=<id>&v=<hash>` as `text/css` with `X-Content-Type-Options: nosniff`. Uploading again with the same id replaces the skin. Built-in ids can't be reused, and built-in skins can't be deleted.

**Preview.** Each skin's **Preview** link opens `/?skin=<id>`. A signed-in admin can always preview; turn on **Let any visitor preview skins** (`allowSkinPreview`) for demo stores. The preview is kept in a `dc_skin` cookie for the session; `/?skin=default` clears it. Preview pages get `noindex`, and layouts keep `?skin` out of the canonical URL.

**In a layout** (the starter's `Shop.astro` does this):

```astro
---
import { SkinHead, getActiveSkin, withoutSkinParam, hasSkinPreviewParam, skinOptionHtmlAttrs } from "@dashcommerce/core/astro";
const skin = await getActiveSkin(Astro);
const canonical = withoutSkinParam(Astro.url);
---
<html data-skin={skin?.id} {...skinOptionHtmlAttrs(skin)} style={skin ? `color-scheme: ${skin.colorScheme}` : undefined}>
  <head>
    <link rel="canonical" href={canonical} />
    {hasSkinPreviewParam(Astro.url) && <meta name="robots" content="noindex" />}
    <!-- the template's own stylesheet first -->
    <SkinHead skin={skin} />
  </head>
```

`SkinHead` links the skin's Google Fonts (from the manifest's `fonts`) and its stylesheet. Merchant colour overrides are a tiny scoped block after that link (values are sanitised colours, not uploaded CSS). Option tokens are another scoped `<style>`; a small inline script sets any `data-*` option attributes that the layout has not already put on `<html>`. With no active skin it renders nothing and the template looks as before.

The built-in skins are generated from `docs/specs/skins/*`; after changing those, run `bun packages/core/scripts/generate-skins.ts` (a test fails when the generated files drift).

## Events & emails

The plugin sends these transactional emails via `ctx.email.send` (HTML + plain text). Each module also exports a pure `compose*()` helper returning `{ subject, text, html }` if the host sends mail itself (see [`@dashcommerce/mailer`](../mailer)).

| Event | Template | Triggered by |
|---|---|---|
| Order receipt | `emails/receipt` | Webhook `charge.succeeded` / `checkout.session.completed` |
| Refund | `emails/refund` | Webhook `charge.refunded` or admin refund POST |
| Subscription started | `emails/subscription-started` | The webhook or return check that first finds a subscription active or trialing with a customer |
| Subscription renewed | `emails/subscription-renewed` | Webhook `invoice.payment_succeeded` (cycle only), or a provider's renewal charge |
| Dunning | `emails/dunning` | Webhook `invoice.payment_failed` |
| Subscription link | `emails/subscription-link` | `POST /subscriptions/new-link` from an expired subscription link, at most once per 5 minutes |
| Abandoned cart | `emails/abandoned-cart` | Hourly cron, per `settings:abandonedCartDelayHours` |
| Review request | `emails/review-request` | Order status → `completed` on physical items |
| Vendor invite | `emails/vendor-onboarding` | `startOnboarding()` in `vendors/onboarding.ts` |
| Vendor activated | `emails/vendor-onboarding` | Webhook `account.updated` when `chargesEnabled` flips true |
| Vendor payout | `emails/vendor-payout` | Webhook `payout.paid` |
| Vendor settings link | `emails/vendor-settings-link` | `POST /admin/vendors/settings-link` |
| Vendor new order | `emails/vendor-order` | Order creation, beside the receipt: one per vendor with lines on the order |

All senders are idempotent via `ctx.kv` de-dup keys. The subscription emails carry a signed link to the subscription's own page (`/subscriptions/<token>`): 7 days in emails, 1 hour on the account page.

Authorised extensions also see an `integration_events` outbox (`order.paid`, `order.cancelled`, `order.refunded`). Auth is `X-DashCommerce-Extension-Secret` matching `settings:extensionSecret`. See [docs/specs/extension-api.md](../../docs/specs/extension-api.md). EmDash plugins cannot call each other in-process.

## Development

```sh
bun install
bun run typecheck
bun run build          # tsdown bundles index + sandbox-entry + admin/entry
bun run dev            # tsdown --watch
bun test               # 66 tests across money / cart / coupons / webhook / tokens / split
```

`src/astro/` is shipped as source — it is NOT bundled. It imports `.astro` components that rolldown can't compile; the host's Astro build resolves the imports at consumer build time.

## License

MIT
