# @dashcommerce/core

The e-commerce plugin for [EmDash CMS](https://github.com/emdash-cms/emdash).

**Current npm version: 0.3.4.** See the monorepo README for the full feature list and quick start, or [dashcommerce.dev/docs](https://dashcommerce.dev/docs) for guides. Live demo: [demo.dashcommerce.dev](https://demo.dashcommerce.dev).

## Package exports

| Entry | Context | Purpose |
|---|---|---|
| `.` | Vite / build time | Descriptor factory (`dashcommerce()`) — imported in `astro.config.mjs`. Side-effect-free. |
| `./sandbox` | Runtime server | `definePlugin({ hooks, routes })` loaded by the emdash runtime. Sandbox-safe. |
| `./admin` | Browser | React admin pages + dashboard widgets + field widgets. |
| `./astro` | Host SSR | `blockComponents` registry for Portable Text block renderers, and `storefrontCurrency(Astro.cookies)`: the cart's currency (from the `dashcommerce_currency` cookie that cart responses set), to pass as `currency` to `<ProductDetails>`, `<ProductCard>` and `<ProductGrid>`; and `await shopperCurrency(Astro.cookies)`, the same but falling back to the shop's default currency before the shopper has a cart, which is what listings should use so a first visit matches the currency picker. Without a `currency` prop, the components and the product blocks use `shopperCurrency` themselves. Pages that use either vary by that cookie, so a page cache must too. |
| `./astro/components/*` | Host SSR | Storefront Astro components (`<ProductCard>`, `<CartSummary>`, etc.). |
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
- `capabilities.splits`: core computes `allocations` (`vendorId`, `accountReference`, `amountMinor`) and `platformRemainderMinor` when the cart has vendor-owned items. Vendors store their payout account under `paymentAccounts[providerId]`; the provider only routes the amounts core supplies.
- `listPayoutBanks`, `resolvePayoutAccount`, `createPayoutAccount`: optional provider-managed payout onboarding. The Vendors page lists banks or mobile-money channels, verifies the account name when the provider supports it, and creates the account; core stores the masked result on the vendor. A provider that creates an active but unverified account (Paystack's `is_verified: false`) should return `verified: false`; core still accepts it for splits. A provider whose look-up only works in some countries lists them in `payoutVerificationCountries` (ISO-2 codes); elsewhere the form doesn't ask for a look-up and the account is saved unverified.
- `capabilities.splitRefunds`: set `false` when the provider cannot refund a split charge. Core then refuses the refund before calling the provider and points the merchant to its dashboard. Missing means yes (Stripe Connect), though vendor shares are not clawed back.
- `splitSettlement` on a `charge.succeeded` event: optional provider-reported per-account amounts, platform remainder and fee. Core stores it on `Order.providerSplits` for reconciliation; it never changes the shares core computed.
- `capabilities.subscriptions` plus optional `getSubscription`, `cancelSubscription` and `resumeSubscription`: core stores the provider's subscription/plan id from the first `charge.succeeded` that carries `subscription`, records later charges as invoices, and dispatches cancel/resume. Return `ProviderSubscriptionInfo`. A provider that cannot pause or change plans in place can omit those methods; core refuses the action with a readable error. When the provider refuses a cancel or resume (for example the subscription is already inactive there), throw `SubscriptionActionRefusedError` with the reason: `POST /admin/subscriptions/action` answers 409 with `{ error, code: "subscription_action_refused" }` instead of 500.
- `capabilities.subscriptionCancel` says when `cancelSubscription` ends a subscription. `period_end`: the customer keeps the period already paid for and is not charged again, so the admin offers only "Cancel at period end". Leave it out when cancelling is immediate: the admin then offers only "Cancel now". Stripe offers both.
- `parseWebhookEvent` may return `subscription.updated` for a cancellation or status change outside a charge. Core updates the local row and does not create an order. If the provider's own subscription id differs from the one core stores, send it as `providerSubscriptionRef`: core remembers it whenever an event carries both ids, and matches a later event that carries only the ref. A `providerSubscriptionToken` the provider needs to change the subscription later is kept on the row (never in admin or storefront responses), and core passes the ref and token back to `cancelSubscription` and `resumeSubscription`. An event that arrives before the first payment has created the subscription is kept for up to a week and applied when it does; the webhook still answers 200 with `{ orphan: true, held: true }`.
- `inPersonMethods`, `listTerminals` and `startInPersonPayment`: counter sales (see "Counter sales" below). Declare any of `"phone"` (a payment prompt on the customer's phone), `"terminal"` (a card terminal) and `"link"` (the provider's own payment page, opened on the customer's phone). `startInPersonPayment` gets `{ orderDraftId, amount, currency, customer: { email, phone? }, method, allocations?, platformRemainderMinor?, metadata?, returnUrl? }` and returns `{ paymentReference, status }`, plus `paymentUrl` (an https page on the provider) for `link`; `returnUrl` is where the provider's page sends the customer after paying. Core then asks `getPaymentStatus(paymentReference)` until the sale settles, so a counter provider must implement it. A `charge.succeeded` webhook for the payment must carry the same `paymentReference` and `orderDraftId`. `listTerminals` returns the account's terminals (`{ id, name }`). Optional: `inPersonCurrencies` limits a method to some currencies (for example `{ phone: ["KES"] }`), and `inPersonSplitMethods` lists the methods that can carry a vendor split (`allocations` and `platformRemainderMinor`, worked out as for online checkout).
- Keep your own transaction fee on the platform (Paystack's `bearer_type: account`, Flutterwave's default) so each vendor receives exactly the share core computed.

`parseWebhookEvent` may return `refund.updated` to move a pending refund to `succeeded` or `failed`. A failed refund stops counting against its order: the refunded total, payment status and order status are worked out again, and stock the refund put back is taken back off.

Event-level dedup skips a repeated delivery even if the first one failed, so a duplicate side effect never runs. The exception is a failure to confirm the payment with the provider (`getPaymentStatus` throwing or not reporting paid). That failure happens before any side effect, so the provider's retry is processed.

A hosted order doesn't wait on the webhook alone. While the thank-you page polls `orders/by-draft`, core asks the provider (`getPaymentStatus`, at most once every 10 seconds per checkout) whether the payment went through, checks the reference, amount and currency against the saved checkout, and records a paid one exactly as the webhook would: same order, stock, emails and subscription. Order creation claims the payment first (an `order-create:<paymentReference>` row in the webhook dedup log), so when the webhook and the return check arrive together only one creates the order and the other is answered as a duplicate. A claim left by a caller that died mid-way is taken over after two minutes. A mismatch or failed payment creates no order and is logged. Stripe still waits for its webhook.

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
POST   /cart/shipping-methods             List rates for current ship-to
POST   /cart/shipping-method              Choose method id
GET    /cart/restore?token={t}            Abandoned-cart recovery link

POST   /checkout/create-intent            Embedded Elements: create PaymentIntent
POST   /checkout/create-session           Hosted Checkout: create Checkout Session
GET    /checkout/mode                     Which mode is active (hosted | embedded)
POST   /checkout/webhook                  Stripe webhook sink (signature-verified)

GET    /orders/by-draft?id={draftId}      Poll order status after checkout

GET    /downloads/serve?token={t}         Signed-URL download delivery

GET    /reviews/list?productId={id}       Paginated reviews
POST   /reviews/item                      Submit a review (moderation queue)

GET    /config-check                      Read-only health check (Stripe keys present, etc.)

GET    /stock?ids={id,id}                 Live on-hand for product cards (plugin `stock_levels`, not published `stock_quantity`)
```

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

24 collections declared in [`storage-collections.ts`](./src/storage-collections.ts):

```
orders · order_items · refunds · refund_dispatches · abandoned_cart_reminders
customers · customer_addresses · product_variants
coupons · coupon_usage · shipping_zones · shipping_methods · shipping_classes
tax_rates · subscriptions · subscription_invoices · reviews · review_summaries
vendors · vendor_payouts · inventory_ledger · stock_levels · download_grants
stripe_events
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
```

## Admin surface

React pages served at `/_emdash/admin/plugins/dashcommerce/*`:

- Orders (list, detail, refund, status transitions, online or counter filter)
- Counter sale (sell in person: phone prompt, Pay on their phone, or card terminal; off until an admin turns it on)
- Customers (list, detail, order history)
- Coupons (CRUD + usage reports)
- Shipping (zones + methods + classes)
- Tax (mode + flat rate + rate table + Stripe Tax status)
- Subscriptions (list, detail, pause/resume, invoice history)
- Reviews (moderation queue, bulk approve/reject)
- Vendors (invite, onboarding status, payout history)
- Menus (storefront nav editor, nested up to 4 levels)
- Reports (revenue + top products + top customers + MRR)
- Settings (all `settings:*` keys with per-key validation)
- Dashboard widgets: Revenue, Low Stock, Recent Orders, Pending Reviews, Failed Renewals

Editors run the shop day to day; refunds and payment settings are for EmDash Admins only.

EmDash refuses a private plugin route to anyone without the route's `permission`, and a route that declares none needs `plugins:manage`, which only Admins hold. The admin routes behind the Orders, Customers, Coupons, Shipping, Tax, Subscriptions, Reviews, Vendors, Reports, Settings and Counter sale pages, and the dashboard widgets, declare `plugins:read` (Editors and up), the permission EmDash's admin uses to show plugins and their pages. EmDash checks one permission per route, not per method, so DashCommerce checks the caller's role (`ctx.user.role`) itself on the money actions:

- `POST /admin/orders/refund` — 403 "Only an admin can issue refunds."
- `POST /admin/settings` with the payment provider, checkout mode, Stripe keys or a provider's keys — 403 "Only an admin can change payment settings." Other settings save as before.
- `POST /admin/settings` with the marketplace switch (`connectEnabled`) or the platform fee (`connectPlatformFeePercent`) — 403 "Only an admin can change vendor payout settings."
- `POST /admin/settings` with counter sales on or off, the counter's idle time or the shop email for walk-in sales — 403 "Only an admin can change counter sale settings."
- `POST /admin/orders/status` to Refunded or Partially refunded — 403 "Only an admin can mark an order refunded." A refunded status should come from a real refund; an admin can still set one by hand for a refund made in the provider's dashboard. The order page hides those two statuses from non-admins.
- `POST /admin/stripe/ping` and `POST /admin/payments/check-connection` — admin-only, since only an admin can set the keys they test.
- `POST /admin/subscriptions/action` (cancel, resume) — 403 "Only an admin can change a subscription."
- Vendor payout changes: `POST`/`PATCH /admin/vendors/item`, `/admin/vendors/onboard-link`, `/admin/vendors/payout-account` and its `/resolve` — 403 "Only an admin can manage vendor payouts." Listing vendors stays open.

Editors can still change things that affect what customers pay: they create and edit coupons, shipping rates and tax rates, change the tax mode, flat tax rate and currencies in Settings, and set an order to processing, on hold, completed or cancelled. None of these moves money at the provider; cancelling changes the order's status only. `POST /admin/stock/set` writes live on-hand in `stock_levels` plus a ledger entry. Publishing the same `stock_quantity` again is a no-op in EmDash, so this is how a merchant restocks back to the published baseline.

Routes that are Admin-only throughout declare no permission, so EmDash refuses Editors before DashCommerce runs: `/admin/orders/refund`, `/admin/subscriptions/action`, `/admin/vendors/onboard-link`, `/admin/vendors/payout-account` and its `/resolve`, `/admin/vendors/refresh`, `/admin/vendors/payouts`, `/admin/stripe/ping` and `/admin/payments/check-connection`. EmDash 0.37 has no route permissions, so there only Admins reach any admin route.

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

After a 409, core holds the order (`refund-unconfirmed:<orderId>` in KV) until the same `refundRequestId` ends recorded or refused. While it's held, any other refund for that order, or the same id with another amount or currency, gets the same 409 and no provider call. The order detail returns the hold as `unconfirmedRefund` (or `null`), so the admin's refund card stays locked to it after a reload, in another tab, or for another admin, and offers "Check refund status", which resends the same request id. Each provider finds a refund it already made for that id rather than make another: Paystack by the tag in its merchant note, Stripe by `metadata.refundRequestId` (its Idempotency-Key lasts only 24 hours), Flutterwave by its tag and dispatch reservation.

If the provider's refund webhook records the refund before the retry (Stripe's `charge.refunded`), the retry finds that row and returns it without counting the refund twice. The two limits are an unconfirmed Stripe refund made before refunds carried `metadata.refundRequestId`, which is matched by its Stripe refund id instead, and two different refunds submitted at the same instant: the hold is written only after an unclear answer, so both can reach the provider.

## Events & emails

The plugin sends these transactional emails via `ctx.email.send` (HTML + plain text). Each module also exports a pure `compose*()` helper returning `{ subject, text, html }` if the host sends mail itself (see [`@dashcommerce/mailer`](../mailer)).

| Event | Template | Triggered by |
|---|---|---|
| Order receipt | `emails/receipt` | Webhook `charge.succeeded` / `checkout.session.completed` |
| Refund | `emails/refund` | Webhook `charge.refunded` or admin refund POST |
| Subscription renewed | `emails/subscription-renewed` | Webhook `invoice.payment_succeeded` (cycle only) |
| Dunning | `emails/dunning` | Webhook `invoice.payment_failed` |
| Abandoned cart | `emails/abandoned-cart` | Hourly cron, per `settings:abandonedCartDelayHours` |
| Review request | `emails/review-request` | Order status → `completed` on physical items |
| Vendor invite | `emails/vendor-onboarding` | `startOnboarding()` in `vendors/onboarding.ts` |
| Vendor activated | `emails/vendor-onboarding` | Webhook `account.updated` when `chargesEnabled` flips true |
| Vendor payout | `emails/vendor-payout` | Webhook `payout.paid` |

All senders are idempotent via `ctx.kv` de-dup keys.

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
