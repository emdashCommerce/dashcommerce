# DashCommerce

[![npm](https://img.shields.io/npm/v/@dashcommerce/core?label=%40dashcommerce%2Fcore)](https://www.npmjs.com/package/@dashcommerce/core)
[![npm downloads](https://img.shields.io/npm/dw/@dashcommerce/core)](https://www.npmjs.com/package/@dashcommerce/core)
[![GitHub stars](https://img.shields.io/github/stars/emdashCommerce/dashcommerce?style=social)](https://github.com/emdashCommerce/dashcommerce)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**WooCommerce-class commerce for [EmDash CMS](https://github.com/emdash-cms/emdash)** — the Astro-native, Cloudflare-powered WordPress successor.

Full-featured ecommerce in one plugin: products, cart, checkout, orders, subscriptions, multi-vendor marketplace, and more. Runs on Cloudflare Workers or Node.js (Railway, Render, etc.). Typed end-to-end. MIT licensed.

## Get Started in 60 Seconds

```sh
npm create @dashcommerce@latest
```

Scaffolds a complete storefront with EmDash + DashCommerce, demo products, and Stripe test mode ready to go.

🎯 **Live Demo**: [demo.dashcommerce.dev](https://demo.dashcommerce.dev)  
📘 **Docs**: [dashcommerce.dev/docs](https://dashcommerce.dev/docs)  
💬 **Issues**: [github.com/emdashCommerce/dashcommerce/issues](https://github.com/emdashCommerce/dashcommerce/issues)

## Current Release

Latest [`@dashcommerce/core`](https://www.npmjs.com/package/@dashcommerce/core) on npm (badge at the top of this README). Peer **EmDash `>=0.37.0 <0.38.0 || >=1.1.0 <1.9.0`** from `packages/core/package.json`. 0.37.x installs stay valid; EmDash 1.1 to 1.8 installs pass peer checks. Skip `emdash@1.0.0` (wrong codebase on npm) and untested 0.38 to 0.42 until peers widen.

| Package | Version | EmDash Compatibility |
|---|---|---|
| [`@dashcommerce/core`](https://www.npmjs.com/package/@dashcommerce/core) | [![npm](https://img.shields.io/npm/v/@dashcommerce/core)](https://www.npmjs.com/package/@dashcommerce/core) | EmDash 0.37.x or 1.1-1.8 |
| [DashCommerce Lite](https://plugins.emdashcms.com/plugins/@dashcommerce.bsky.social/dashcommerce-lite) (`dashcommerce-lite`, EmDash plugin registry) | 0.2.0 | EmDash 1.3+ |
| `@dashcommerce/create` | [![npm](https://img.shields.io/npm/v/@dashcommerce/create)](https://www.npmjs.com/package/@dashcommerce/create) | Scaffolds from `emdashCommerce/starter` |

Stay on **0.1.x** if you need EmDash 0.28.x — that line remains on npm and is not bricked by 0.2.x.

The v1.0 feature roadmap is code-complete. SemVer: `0.x` may include minor breaking changes until **1.0.0** — see [CHANGELOG.md](./CHANGELOG.md).

### Discoverability

EmDash's default plugin discovery is the [Atmosphere registry](https://docs.emdashcms.com/plugins/registry/) ([plugins.emdashcms.com](https://plugins.emdashcms.com/)). There are two ways to run DashCommerce:

- **DashCommerce Lite** is in the registry as [`dashcommerce-lite`](https://plugins.emdashcms.com/plugins/@dashcommerce.bsky.social/dashcommerce-lite). It is a sandboxed plugin you install from the EmDash admin, with no npm step: simple products from your content, a cart, Stripe hosted Checkout, stock tracking, refunds, and pages for orders, stock and settings. On Cloudflare it needs the **Workers Paid** plan, because EmDash runs sandboxed plugins in Worker Loaders. Source and setup: [`packages/lite`](./packages/lite).
- **Full DashCommerce** is `@dashcommerce/core` on npm, a native plugin (too large for the registry's 256 KB sandbox cap) with subscriptions, variable products, Connect marketplaces and the full admin. Start with `npm create @dashcommerce@latest`. The [DashCommerce Setup](https://plugins.emdashcms.com/plugins/@dashcommerce.bsky.social/dashcommerce) registry listing shows these install steps inside your admin.

**Do not install Lite alongside `@dashcommerce/core`.** Each runs its own cart, checkout, orders and Stripe webhook. Pick one.

## FAQ

### Is this the same as Urumi’s `dash-commerce`?

No. **DashCommerce (`@dashcommerce/core`)** is a Stripe-native commerce plugin: products, cart, checkout, subscriptions, Connect marketplace, and a React admin inside EmDash.

**Urumi’s `dash-commerce`** focuses on **WooCommerce REST v3 + Store API compatibility** so existing Woo clients can talk to EmDash.

If you want a full store on Astro + EmDash with Stripe, use DashCommerce. If you need drop-in Woo API paths for legacy clients, evaluate Urumi.

## Why DashCommerce

- **Deploy Anywhere**: Cloudflare Workers (edge) or Node.js (Railway, Render, your VPS)
- **Modern Auth**: Passkey support via EmDash's built-in auth system
- **Stripe Native**: Hosted Checkout, Payment Element, Subscriptions, Connect for multi-vendor
- **Type-Safe**: End-to-end TypeScript, from admin UI to storefront islands
- **Sandboxed option**: DashCommerce Lite runs in EmDash's plugin sandbox and installs from the plugin registry
- **Open Source**: MIT core; extensible plugin architecture

## Feature Highlights

Every feature category WooCommerce ships, in one plugin:

**Core Commerce**: Products (simple, variable, subscription, digital), multi-currency, cart, hosted Stripe checkout, orders with refunds, customer portal

**Growth Tools**: Coupons, shipping zones, tax automation (Stripe Tax optional), inventory management, reviews

**Advanced**: Subscriptions with trials & dunning, multi-vendor marketplace (Stripe Connect), abandoned cart recovery, transactional email

**Admin**: React dashboard with revenue reports, top products/customers, and MRR tracking

See [**What's in the box**](#whats-in-the-box) below for the complete feature breakdown.

## Upgrading from 0.1.x?

DashCommerce 0.2.x requires EmDash 0.37+. If you're on 0.1.x (EmDash 0.28.x), follow the migration guide below.

**⚠️ Important**: Do NOT mix DashCommerce 0.2.x with EmDash < 0.37.0, or DashCommerce 0.1.x with EmDash >= 0.29.0. Incompatible versions fail with clear error messages at plugin initialization. 0.2.x after this peer catch-up also accepts EmDash 1.1+.

### Upgrade Path: 0.1.x → 0.2.x

**Prerequisites**: Backup your database and verify your local dev environment works before upgrading production.

**Step 1: Update all dependencies together**

```bash
# Recommended: EmDash 1.x + DashCommerce 0.2.x
npm install emdash@^1.1.0 @emdash-cms/admin@^1.1.0 @dashcommerce/core@^0.2.0

# For Cloudflare deployments, also update:
npm install @emdash-cms/cloudflare@^1.1.0

# Or stay on EmDash 0.37.x:
npm install emdash@^0.37.0 @emdash-cms/admin@^0.37.0 @dashcommerce/core@^0.2.0
```

**Step 2: Apply EmDash patch (required)**

DashCommerce requires [a small patch to EmDash](/packages/core/patches/emdash@1.1.0.patch) for webhook handling and response passthrough. Matching 0.37.0, 1.2.0, 1.3.0, 1.3.1, 1.4.0, 1.5.0, 1.6.0, 1.7.0, 1.7.1 and 1.8.0 patches ship alongside it. Patches are version-exact (hashed dist files); npm and yarn users must copy the file that matches the resolved `emdash` version into the app root. See [`packages/core/patches/README.md`](/packages/core/patches/README.md).

```bash
# Using Bun (recommended) - add to package.json (use the key that matches your resolved emdash version):
{
  "patchedDependencies": {
    "emdash@0.37.0": "node_modules/@dashcommerce/core/patches/emdash@0.37.0.patch",
    "emdash@1.1.0": "node_modules/@dashcommerce/core/patches/emdash@1.1.0.patch",
    "emdash@1.2.0": "node_modules/@dashcommerce/core/patches/emdash@1.2.0.patch",
    "emdash@1.3.0": "node_modules/@dashcommerce/core/patches/emdash@1.3.0.patch",
    "emdash@1.3.1": "node_modules/@dashcommerce/core/patches/emdash@1.3.1.patch",
    "emdash@1.4.0": "node_modules/@dashcommerce/core/patches/emdash@1.4.0.patch",
    "emdash@1.5.0": "node_modules/@dashcommerce/core/patches/emdash@1.5.0.patch",
    "emdash@1.6.0": "node_modules/@dashcommerce/core/patches/emdash@1.6.0.patch",
    "emdash@1.7.0": "node_modules/@dashcommerce/core/patches/emdash@1.7.0.patch",
    "emdash@1.7.1": "node_modules/@dashcommerce/core/patches/emdash@1.7.1.patch",
    "emdash@1.8.0": "node_modules/@dashcommerce/core/patches/emdash@1.8.0.patch"
  }
}

# Then reinstall:
bun install
```

See [`patches/README.md`](/packages/core/patches/README.md) for pnpm/npm/yarn instructions.

**Step 3: Update Astro config (if using Cloudflare Workers)**

EmDash 0.37 imports `cloudflare:*` runtime modules that must be externalized for Node.js builds:

```ts
// astro.config.mjs
export default defineConfig({
  // ... existing config
  vite: {
    build: {
      rollupOptions: {
        external: target === "node" ? [/^cloudflare:/] : [],
      },
    },
  },
});
```

**Step 4: Test checkout and webhooks**

1. Place a test order using Stripe test cards
2. Verify webhook signature verification works
3. Check that Stripe webhooks return HTTP 200 (not `{}`)
4. Test subscription creation/renewal if using subscriptions

**Step 5: Deploy to production**

After verifying everything works locally, deploy to your hosting environment and monitor for any compatibility warnings in logs.

### Stay on 0.1.x (no action required)

If you're not ready to upgrade to EmDash 0.37:

```bash
# Pin to the latest 0.1.x release
npm install @dashcommerce/core@^0.1.5

# Keep EmDash on 0.28.x
npm install emdash@^0.28.0 @emdash-cms/admin@^0.28.0
```

The 0.1.x line remains on npm and will continue working with EmDash 0.28.x. However, new features and non-security fixes will only land in 0.2.x+.

### Breaking Changes in 0.2.0

- **Minimum EmDash version**: Now `0.37.0` (was `0.28.0`). Current peer also admits EmDash `>=1.1.0 <1.9.0`.
- **Patch required**: Apply the patch that matches your resolved EmDash version (`emdash@0.37.0`, `emdash@1.1.0`, `emdash@1.2.0`, `emdash@1.3.0`, `emdash@1.3.1`, `emdash@1.4.0`, `emdash@1.5.0`, `emdash@1.6.0`, `emdash@1.7.0`, `emdash@1.7.1`, or `emdash@1.8.0`) for webhooks, raw Response passthrough, and Postgres jsonb plugin-storage reads. `patchedDependencies` only applies in the consumer's root, so npm/yarn installs must copy the matching file from `@dashcommerce/core/patches`.
- **Node.js builds**: Must externalize `cloudflare:*` modules in Vite config
- **Runtime version check**: Plugin will throw on incompatible EmDash versions (fail-closed for safety)

See [CHANGELOG.md](/CHANGELOG.md) for full release notes.

## What's in the box

| Area | What ships |
|---|---|
| **Products** | Simple, variable (size/color/etc), grouped, external/affiliate, subscription, digital-download — one collection, one type switch |
| **Multi-currency** | Per-product price maps, customer-selected currency at cart, per-currency minor-units handling |
| **Cart & Checkout** | Hosted Stripe Checkout (default) + embedded Payment Element fallback; Apple/Google Pay; guest + logged-in |
| **Orders** | Admin dashboard with refund / partial-refund UI, order timeline, draft-to-paid pipeline |
| **Customers** | Address book, order history, self-service portal (email-link, no password needed for first access) |
| **Coupons** | Fixed/percent × cart/product, free-shipping, product/category exclusions, usage limits |
| **Shipping** | Multi-zone, flat-rate / free / local-pickup / weight-based; per-product shipping classes |
| **Tax** | Flat-rate, rate-table (by country/region), or Stripe Tax (automatic); tax on shipping toggle |
| **Inventory** | Soft-locks during checkout prevent overselling; low-stock alerts; backorder policy per product |
| **Subscriptions** | Stripe Subscriptions, trials, upgrade/downgrade, pause/resume, dunning, customer portal |
| **Digital downloads** | Signed-URL token downloads, TTL + max-use enforcement, per-order grants |
| **Reviews** | Moderation queue, verified-purchase badge, review aggregates on product pages |
| **Multi-vendor** | Stripe Connect Express onboarding, single-vendor-per-order splits, platform fee, vendor payouts |
| **Abandoned cart** | Cron-driven reminder emails with signed restore links |
| **Transactional email** | Receipt, refund, subscription renewal, dunning, abandoned cart, review request, vendor invite/activation/payout — HTML + plain text |
| **Reports** | Revenue / top products / top customers / MRR inside the admin dashboard |
| **Admin UI** | React pages, dashboard widgets, field widgets, and Portable Text blocks |

## Packages

| Package | Description |
|---|---|
| [`@dashcommerce/core`](./packages/core) | The plugin — hooks, routes, admin UI, storefront islands |
| [`@dashcommerce/starter`](./packages/starter) | Reference EmDash storefront that exercises every feature |
| [`@dashcommerce/newsletter`](./packages/newsletter) | Optional: footer / form subscriptions. GudLetter by default, plus a generic webhook |
| [`@dashcommerce/mailer`](./packages/mailer) | Optional: Resend, Postmark, Amazon SES, SMTP, or console for transactional email |

The marketing / docs site source also lives in this monorepo under [`site/`](./site) and serves <https://dashcommerce.dev>. Skins, templates, and extensions: [marketplace.dashcommerce.dev](https://marketplace.dashcommerce.dev).

## Quick start

### Already have an EmDash site? (30 seconds)

```sh
bun add @dashcommerce/core
```

Register the plugin in `astro.config.mjs`:

```ts
import { dashcommerce } from "@dashcommerce/core";

emdash({ plugins: [dashcommerce()] });
```

Merge the products collection + taxonomies into your seed file and re-apply:

```sh
bunx dashcommerce-merge-seed
bun emdash seed --on-conflict=update
```

Open `/_emdash/admin/plugins/dashcommerce/settings` and paste your Stripe test keys.

Want sample data to play with? Add `--with-demo-catalog` to seed six example products (one per type) plus curated category/tag terms:

```sh
bunx dashcommerce-merge-seed --with-demo-catalog
bun emdash seed --on-conflict=update
```

The merge step is idempotent — it only replaces DashCommerce's own entries (the `products` collection, `product_category` / `product_tag` taxonomies) and, with `--with-demo-catalog`, only appends demo products whose ids aren't already in your seed. Everything else is preserved. If you prefer to assemble the seed in code, import `mergeDashCommerceSeed(seed, { withDemoCatalog })` from `@dashcommerce/core`.

### Starting fresh?

Use the scaffold command from the top of this README:

```sh
npm create @dashcommerce@latest
```

This clones [`@dashcommerce/starter`](./packages/starter) with a fully-wired storefront, demo catalog, and Stripe test mode ready.

Or wire it manually:

```ts
// astro.config.mjs
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { sqlite } from "emdash/db";
import { local } from "emdash/storage/local";
import { dashcommerce } from "@dashcommerce/core";

export default defineConfig({
  integrations: [
    emdash({
      database: sqlite({ url: "file:./data.db" }),
      storage: local({ directory: "./uploads", baseUrl: "/_emdash/api/media/file" }),
      plugins: [dashcommerce()],
    }),
  ],
});
```

```sh
bun emdash init
bunx dashcommerce-merge-seed
bun emdash seed --on-conflict=update
bun dev
```

Full walkthrough: [Getting started](https://dashcommerce.dev/docs/getting-started) · [Stripe setup](https://dashcommerce.dev/docs/stripe).

## Architecture at a glance

```
astro.config.mjs
  └─ emdash({ plugins: [dashcommerce()] })
       │
       ├─ Vite build ──► packages/core/src/index.ts          # descriptor only, side-effect-free
       │
       └─ Runtime    ──► packages/core/src/sandbox-entry.ts  # hooks + routes
                          │
                          ├─ routes/cart.ts        (public)
                          ├─ routes/checkout.ts   (public)
                          ├─ routes/webhook.ts    (public; Stripe-signed)
                          ├─ routes/admin-api.ts  (admin-gated)
                          └─ further route modules
```

Hard rules the sandbox entry and everything it imports obey:

- No Node built-ins (`fs`, `crypto`, `node:*`) — crypto via `crypto.subtle`, HTTP via `ctx.http.fetch`
- All money as integer minor units (`Money = { currency, amount }`), ISO 4217; mixed-currency ops throw
- Every Stripe webhook is idempotent via unique-indexed Stripe IDs; duplicates return HTTP 200
- Webhook signature verification happens before any side effect
- Cart re-prices server-side on every mutation *and* on every read — no client-sent prices trusted

## Development

```sh
bun install
bun run typecheck
bun run build
bun test
```

Per-package loop:

```sh
cd packages/core && bun run dev    # tsdown --watch
cd packages/starter && bun run dev # Astro on :4321
```

Stripe webhook forwarding for local dev:

```sh
stripe listen --forward-to localhost:4321/_emdash/api/plugins/dashcommerce/checkout/webhook
```

## Contributing

Pre-release, so the surface is still shifting. Small PRs welcome; large new features please open an issue first so we can align with the roadmap in `CHANGELOG.md`. See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for setup, tests and provider conventions, and the issue templates for bugs, features and new providers. Report vulnerabilities privately per [`SECURITY.md`](./SECURITY.md).

## Contributors

<!-- contributors:start -->
<table>
  <tr>
    <td align="center" valign="top" width="14%">
      <a href="https://github.com/cavewebs">
        <img src="https://avatars.githubusercontent.com/u/5629973?v=4&amp;s=80" width="80" height="80" alt="Timchosen Uzua" style="border-radius:50%" />
        <br />
        Timchosen Uzua
      </a>
    </td>
    <td align="center" valign="top" width="14%">
      <a href="https://github.com/alexasomba">
        <img src="https://avatars.githubusercontent.com/u/3323537?v=4&amp;s=80" width="80" height="80" alt="Alexander Asomba" style="border-radius:50%" />
        <br />
        Alexander Asomba
      </a>
    </td>
    <td align="center" valign="top" width="14%">
      <a href="https://github.com/moset15">
        <img src="https://avatars.githubusercontent.com/u/76890344?v=4&amp;s=80" width="80" height="80" alt="Moseti Nyaenya" style="border-radius:50%" />
        <br />
        Moseti Nyaenya
      </a>
    </td>
    <td align="center" valign="top" width="14%">
      <a href="https://github.com/half2me">
        <img src="https://avatars.githubusercontent.com/u/6759894?v=4&amp;s=80" width="80" height="80" alt="Benjamin Tamasi" style="border-radius:50%" />
        <br />
        Benjamin Tamasi
      </a>
    </td>
    <td align="center" valign="top" width="14%">
      <a href="https://github.com/LiusDev">
        <img src="https://avatars.githubusercontent.com/u/100958868?v=4&amp;s=80" width="80" height="80" alt="Dao Xuan Quy" style="border-radius:50%" />
        <br />
        Dao Xuan Quy
      </a>
    </td>
    <td align="center" valign="top" width="14%">
      <a href="https://github.com/robertmonroe">
        <img src="https://avatars.githubusercontent.com/u/29613363?v=4&amp;s=80" width="80" height="80" alt="robertmonroe" style="border-radius:50%" />
        <br />
        robertmonroe
      </a>
    </td>
    <td align="center" valign="top" width="14%">
      <a href="https://github.com/jezweb">
        <img src="https://avatars.githubusercontent.com/u/13249054?v=4&amp;s=80" width="80" height="80" alt="Jeremy Dawes" style="border-radius:50%" />
        <br />
        Jeremy Dawes
      </a>
    </td>
  </tr>
</table>
<!-- contributors:end -->

Avatars and names come from GitHub. Refresh the grid after merges with `bun scripts/update-contributors.ts`.

## License

MIT
