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
- `capabilities.subscriptions` plus optional `getSubscription`, `cancelSubscription` and `resumeSubscription`: core stores the provider's subscription/plan id from the first `charge.succeeded` that carries `subscription`, records later charges as invoices, and dispatches cancel/resume. Return `ProviderSubscriptionInfo`. A provider that cannot pause or change plans in place can omit those methods; core refuses the action with a readable error.
- `parseWebhookEvent` may return `subscription.updated` for a cancellation or status change outside a charge. Core updates the local row and does not create an order.
- Keep your own transaction fee on the platform (Paystack's `bearer_type: account`, Flutterwave's default) so each vendor receives exactly the share core computed.

`parseWebhookEvent` may return `refund.updated` to move a pending refund to `succeeded` or `failed`. A failed refund stops counting against its order: the refunded total, payment status and order status are worked out again, and stock the refund put back is taken back off.

Event-level dedup skips a repeated delivery even if the first one failed, so a duplicate side effect never runs. The exception is a failure to confirm the payment with the provider (`getPaymentStatus` throwing or not reporting paid). That failure happens before any side effect, so the provider's retry is processed.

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
POST   /cart/shipping-location            Set country + postal (hosted checkout pre-flight)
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

- Orders (list, detail, refund, status transitions)
- Customers (list, detail, order history)
- Coupons (CRUD + usage reports)
- Shipping (zones + methods + classes)
- Tax (mode + flat rate + rate table + Stripe Tax status)
- Subscriptions (list, detail, pause/resume, invoice history)
- Reviews (moderation queue, bulk approve/reject)
- Vendors (invite, onboarding status, payout history)
- Menus (storefront nav editor, nested up to 4 levels)
- Reports (revenue + top products + top customers + MRR)
- Appearance (storefront skins: activate, preview, upload, delete)
- Settings (all `settings:*` keys with per-key validation)
- Dashboard widgets: Revenue, Low Stock, Recent Orders, Pending Reviews, Failed Renewals

Editors run the shop day to day; refunds and payment settings are for EmDash Admins only.

EmDash refuses a private plugin route to anyone without the route's `permission`, and a route that declares none needs `plugins:manage`, which only Admins hold. The admin routes behind the Orders, Customers, Coupons, Shipping, Tax, Subscriptions, Reviews, Vendors, Reports and Settings pages, and the dashboard widgets, declare `plugins:read` (Editors and up), the permission EmDash's admin uses to show plugins and their pages. EmDash checks one permission per route, not per method, so DashCommerce checks the caller's role (`ctx.user.role`) itself on the money actions:

- `POST /admin/orders/refund` — 403 "Only an admin can issue refunds."
- `POST /admin/settings` with the payment provider, checkout mode, Stripe keys or a provider's keys — 403 "Only an admin can change payment settings." Other settings save as before.
- `POST /admin/settings` with the marketplace switch (`connectEnabled`) or the platform fee (`connectPlatformFeePercent`) — 403 "Only an admin can change vendor payout settings."
- `POST /admin/orders/status` to Refunded or Partially refunded — 403 "Only an admin can mark an order refunded." A refunded status should come from a real refund; an admin can still set one by hand for a refund made in the provider's dashboard. The order page hides those two statuses from non-admins.
- `POST /admin/stripe/ping` and `POST /admin/payments/check-connection` — admin-only, since only an admin can set the keys they test.
- `POST /admin/subscriptions/action` (cancel, resume) — 403 "Only an admin can change a subscription."
- Vendor payout changes: `POST`/`PATCH /admin/vendors/item`, `/admin/vendors/onboard-link`, `/admin/vendors/payout-account` and its `/resolve` — 403 "Only an admin can manage vendor payouts." Listing vendors stays open.

Editors can still change things that affect what customers pay: they create and edit coupons, shipping rates and tax rates, change the tax mode, flat tax rate and currencies in Settings, and set an order to processing, on hold, completed or cancelled. None of these moves money at the provider; cancelling changes the order's status only. `POST /admin/stock/set` writes live on-hand in `stock_levels` plus a ledger entry. Publishing the same `stock_quantity` again is a no-op in EmDash, so this is how a merchant restocks back to the published baseline.

Routes that are Admin-only throughout declare no permission, so EmDash refuses Editors before DashCommerce runs: `/admin/orders/refund`, `/admin/subscriptions/action`, `/admin/vendors/onboard-link`, `/admin/vendors/payout-account` and its `/resolve`, `/admin/vendors/refresh`, `/admin/vendors/payouts`, `/admin/stripe/ping` and `/admin/payments/check-connection`. EmDash 0.37 has no route permissions, so there only Admins reach any admin route.

A call with no signed-in user is refused. The order detail and settings responses carry `canRefund` and `_canManagePayments`, so the admin shows non-admins a short note instead of the refund form and greys out the payment cards.

The admin follows the EmDash admin's light or dark mode: its colours come from EmDash's theme tokens, with light fallbacks for hosts without them. It uses CSS `color-mix()`, so it needs a browser from 2023 or later (Chrome 111, Safari 16.2, Firefox 113).

To restyle it, set any of these CSS variables in your admin: `--dc-card-bg`, `--dc-card-fg`, `--dc-text-muted`, `--dc-text-subtle`, `--dc-label`, `--dc-input-bg`, `--dc-input-fg`, `--dc-border`, `--dc-hairline`. Status badges, destructive buttons, dialog backdrops and shadows use fixed colours that read the same in both modes.

Field widgets (for use in any collection via `widget: "dashcommerce:<name>"`):

- `vendor-select` — picks a vendor from `vendors` storage
- `price-map` — multi-currency price input, respects `settings:enabledCurrencies`

Portable Text blocks (for any rich-text field):

- `product-embed` — single product card by slug
- `product-grid` — N products from a category slug
- `review-quote` — inline quote of an approved review

## Skins

A skin restyles the storefront (colours, type, radius, small styling details) at runtime, with no rebuild. It is one CSS file plus a `dashcommerce-skin.json` manifest; see [docs/specs/templates-and-skins.md](../../docs/specs/templates-and-skins.md) §3–4 for the token contract and the rules.

**Activate a built-in skin.** Core ships Calm shelf (`calm`), Bold blocks (`bold`) and Dark precision (`precision`). In the admin, open **Appearance** and click **Activate** on a skin; **Use default look** goes back to the template's own design. The choice is the `storefrontSkin` setting (`""` is the default look), so it can also be set with `POST /admin/settings` `{ "storefrontSkin": "calm" }` or `POST /admin/skins/activate` `{ "id": "calm" }`. Changing skins is for Admins only.

**Upload a skin.** On **Appearance**, choose a skin `.zip` (its `dashcommerce-skin.json` and CSS, optionally in one folder) or pick the manifest and CSS file together. The upload is checked with the same rules as `docs/specs/tools/check-skin.mjs`: every selector scoped under `html[data-skin="<id>"]`, every required token set, CSS at most 40 KB and manifest at most 16 KB, no `@import`, `@font-face`, external `url()` or `</style>`, no hiding core components or the merchant's hero media, and a `prefers-reduced-motion` block for animations. Errors are listed on the page and nothing is saved. A valid skin is parsed and re-serialised with postcss and only that text is stored (`skins` storage collection) and served, from `GET /_emdash/api/plugins/dashcommerce/skins/css?id=<id>&v=<hash>` as `text/css` with `X-Content-Type-Options: nosniff`. Uploading again with the same id replaces the skin. Built-in ids can't be reused, and built-in skins can't be deleted.

**Preview.** Each skin's **Preview** link opens `/?skin=<id>`. A signed-in admin can always preview; turn on **Let any visitor preview skins** (`allowSkinPreview`) for demo stores. The preview is kept in a `dc_skin` cookie for the session; `/?skin=default` clears it. Preview pages get `noindex`, and layouts keep `?skin` out of the canonical URL.

**In a layout** (the starter's `Shop.astro` does this):

```astro
---
import { SkinHead, getActiveSkin, withoutSkinParam, hasSkinPreviewParam } from "@dashcommerce/core/astro";
const skin = await getActiveSkin(Astro);
const canonical = withoutSkinParam(Astro.url);
---
<html data-skin={skin?.id} style={skin ? `color-scheme: ${skin.colorScheme}` : undefined}>
  <head>
    <link rel="canonical" href={canonical} />
    {hasSkinPreviewParam(Astro.url) && <meta name="robots" content="noindex" />}
    <!-- the template's own stylesheet first -->
    <SkinHead skin={skin} />
  </head>
```

`SkinHead` links the skin's Google Fonts (from the manifest's `fonts`) and its stylesheet; it never inlines skin CSS. With no active skin it renders nothing and the template looks as before.

The built-in skins are generated from `docs/specs/skins/*`; after changing those, run `bun packages/core/scripts/generate-skins.ts` (a test fails when the generated files drift).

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
