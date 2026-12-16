# EmDash Patch Required for DashCommerce

This directory contains patches that must be applied to EmDash for DashCommerce to function correctly.

Patches are version-exact (Bun `patchedDependencies` keys include the resolved version). We currently ship:

| EmDash | Patch |
|---|---|
| 0.37.0 | `patches/emdash@0.37.0.patch` |
| 1.1.0 | `patches/emdash@1.1.0.patch` |
| 1.2.0 | `patches/emdash@1.2.0.patch` |
| 1.3.0 | `patches/emdash@1.3.0.patch` |
| 1.3.1 | `patches/emdash@1.3.1.patch` |
| 1.4.0 | `patches/emdash@1.4.0.patch` |
| 1.5.0 | `patches/emdash@1.5.0.patch` |
| 1.6.0 | `patches/emdash@1.6.0.patch` |
| 1.7.0 | `patches/emdash@1.7.0.patch` |
| 1.7.1 | `patches/emdash@1.7.1.patch` |
| 1.8.0 | `patches/emdash@1.8.0.patch` |

Patches target hashed dist filenames, so they only apply to that exact version. Every EmDash release renames these chunks, patch releases included (1.3.0 to 1.3.1 renamed `routes-*` and `http-route-dispatch-*`), so `emdash@1.3.2` will not pick up the 1.3.1 patch. When the installed EmDash is in the supported range but has no shipped patch, DashCommerce prints a loud warning in the dev/build terminal (from `dashcommerce()` in `astro.config`) and again at plugin init.

The package manager applies the matching file for the version you installed.

## Why Patches Are Required

DashCommerce requires one EmDash fix for most routes, and optionally a legacy body patch:

### 1. Webhook raw body (preferred: declared route — no EmDash patch)

`POST checkout/webhook` declares `request: { body: "text" }` so the exact payload is available as
`routeCtx.input` for HMAC verification. This is the supported EmDash pattern (see
[Plugin API routes → Webhook signature verification](https://docs.emdashcms.com/plugins/creating-plugins/api-routes)).

### 1b. Request Body Cloning (`request.clone().json()`) — legacy hosts only

If an older DashCommerce build has not yet declared the webhook body, EmDash's default JSON parse
consumes the stream and breaks `request.clone().text()`. The patch preserves the original request body by parsing a clone. EmDash 1.8 uses
`readRequestText(request.clone(), ...)` so its request-size limit remains enforced.

On 0.37 this lives in a hashed `dist/menus-*.mjs` chunk. On 1.1 through 1.7.x it lives in `dist/routes-*.mjs` (the hash changes per version).

### 2. Raw Response Passthrough

EmDash wraps plugin route responses in `apiSuccess()`, which serializes Response objects to `{}`. DashCommerce handlers return raw Response objects (cart `Set-Cookie`, webhook `200`, redirects).

EmDash 1.x's official `response: "raw"` path is **not** a substitute: it requires `pluginResponse()` and strips `Set-Cookie` through a header allowlist.

**Fix**: If `result.data` duck-types as a Web `Response` (`status`, `clone`, `headers.get`), return it directly. Do not use `instanceof Response` — that fails across realms. Do not set `response: "raw"` on DashCommerce routes: that field is missing on EmDash 0.37 and the official 1.x raw path strips `Set-Cookie`.

On 0.37 this is in the plugin Astro route module. On 1.1 through 1.7.x dispatch lives in `dist/http-route-dispatch-*.mjs` (hashed per version).

### 3. Postgres `jsonb` plugin storage (`JSON.parse(row.data)`)

On Neon/Postgres, `_plugin_storage.data` is `jsonb`. The `pg` driver returns `row.data` already parsed as an object. EmDash's `PluginStorageRepository` always runs `JSON.parse(row.data)`, which throws `SyntaxError: "[object Object]" is not valid JSON`. That shows up on `GET cart/shipping-methods`, `GET admin/shipping`, and any other route that reads plugin storage.

**Fix**: `typeof row.data === "string" ? JSON.parse(row.data) : row.data` (and the same for `lastItem.data`). SQLite still stores JSON text, so `JSON.parse` still runs there.

This lives in hashed `dist/context-*.mjs` and in `src/database/repositories/plugin-storage.ts`. `routes-*.mjs` does not contain `PluginStorageRepository`.

## Applying the Patch

### Option 1: Using Bun (Recommended)

```bash
# Add to package.json:
{
  "patchedDependencies": {
    "emdash@0.37.0": "patches/emdash@0.37.0.patch",
    "emdash@1.1.0": "patches/emdash@1.1.0.patch",
    "emdash@1.2.0": "patches/emdash@1.2.0.patch",
    "emdash@1.3.0": "patches/emdash@1.3.0.patch",
    "emdash@1.3.1": "patches/emdash@1.3.1.patch",
    "emdash@1.4.0": "patches/emdash@1.4.0.patch",
    "emdash@1.5.0": "patches/emdash@1.5.0.patch",
    "emdash@1.6.0": "patches/emdash@1.6.0.patch",
    "emdash@1.7.0": "patches/emdash@1.7.0.patch",
    "emdash@1.7.1": "patches/emdash@1.7.1.patch",
    "emdash@1.8.0": "patches/emdash@1.8.0.patch"
  }
}

# Then run:
bun install
```

### Option 2: Using pnpm

```bash
# Add to package.json:
{
  "pnpm": {
    "patchedDependencies": {
      "emdash@0.37.0": "patches/emdash@0.37.0.patch",
      "emdash@1.1.0": "patches/emdash@1.1.0.patch",
      "emdash@1.2.0": "patches/emdash@1.2.0.patch",
      "emdash@1.3.0": "patches/emdash@1.3.0.patch",
      "emdash@1.3.1": "patches/emdash@1.3.1.patch",
      "emdash@1.4.0": "patches/emdash@1.4.0.patch",
      "emdash@1.5.0": "patches/emdash@1.5.0.patch",
      "emdash@1.6.0": "patches/emdash@1.6.0.patch",
      "emdash@1.7.0": "patches/emdash@1.7.0.patch",
      "emdash@1.7.1": "patches/emdash@1.7.1.patch",
      "emdash@1.8.0": "patches/emdash@1.8.0.patch"
    }
  }
}

# Then run:
pnpm install
```

### Option 3: Using patch-package (npm/yarn)

```bash
# Install patch-package:
npm install -D patch-package

# Add to package.json scripts:
{
  "scripts": {
    "postinstall": "patch-package"
  }
}

# Copy the patch that matches your installed EmDash version:
cp node_modules/@dashcommerce/core/patches/emdash@0.37.0.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.1.0.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.2.0.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.3.0.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.3.1.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.4.0.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.5.0.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.6.0.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.7.0.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.7.1.patch patches/
cp node_modules/@dashcommerce/core/patches/emdash@1.8.0.patch patches/

# Run:
npm install
```

## Verification

After applying the patch, verify it worked:

```bash
# 0.37.x
grep "request.clone().json()" node_modules/emdash/dist/menus-*.mjs
grep "result.data.clone" node_modules/emdash/dist/astro/routes/api/plugins/_pluginId_/_...path_.mjs

# 1.1.x / 1.2.x / 1.3.x / 1.4.x / 1.5.x / 1.6.x / 1.7.x
grep "request.clone().json()" node_modules/emdash/dist/routes-*.mjs
grep "result.data.clone" node_modules/emdash/dist/http-route-dispatch-*.mjs
grep 'typeof row.data === "string" ? JSON.parse(row.data)' node_modules/emdash/dist/context-*.mjs
```

All three should return matches. If not, the patch was not applied.

## Upstream Status

These fixes have been proposed upstream. Track progress:
- Request cloning: [Needed for webhook signature verification]
- Response passthrough: [Needed for webhook 200 responses, cookies, and redirects]

Once these land in EmDash, this patch will no longer be required and will be removed in a future DashCommerce release.

## What Breaks Without the Patch?

- **Stripe webhooks fail** - Signature verification throws "Body already consumed" (or EmDash 1.x's `ctx.request.text()` guard)
- **Webhook responses return `{}`** - Stripe sees empty JSON instead of 200 OK
- **Cart session cookies don't stick** - `Set-Cookie` is dropped when Response objects are serialized
- **Some redirects don't work** - Response objects are serialized instead of returned
- **Cart shipping and admin shipping crash on Postgres** - `JSON.parse` on an already-parsed jsonb object throws `"[object Object]" is not valid JSON`

If you see any of these issues, the patch is not applied correctly.
