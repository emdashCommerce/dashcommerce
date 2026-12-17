# Buyer Accounts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Buyers sign in with an emailed one-time link and get an account page with their orders, downloads, subscriptions, addresses and billing portal; the admin sees who has an account.

**Architecture:** The plugin owns sign-in tokens (KV), sessions (`customer_sessions` storage) and all account routes (`public: true`, each checks the session cookie itself). The storefront's server-rendered `/account/verify` page is the only place that sets or clears the cookie, so nothing depends on the local EmDash patch. A React island renders the signed-in account page from the account routes.

**Tech Stack:** TypeScript, EmDash 1.8 plugin API (`ctx.kv`, `ctx.storage`, `ctx.email`), Astro 5 pages, React islands, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-17-buyer-accounts-design.md`

## Global Constraints

- Off by default: setting `customerAccountsEnabled` (boolean, default `false`); while false every `account/*` route answers 404 `{ error: "Not found" }`.
- Emails are lowercased and trimmed before every lookup, store and compare.
- Sign-in token: 32 random bytes, base64url, stored only as SHA-256 hex at KV `state:signIn:<hash>` = `{ email, expiresAt }`, lifetime 15 minutes, one use (`getVersioned` + `compareAndDelete`).
- Session cookie: name `dashcommerce_account`, `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`, `Secure` when the request URL is https. Session row id = SHA-256 hex of the cookie value.
- Rate limits: one link per email per 60 s (`state:signInSentAt:<email>`), 10 per IP per clock hour (`state:signInIp:<ip>:<yyyy-mm-ddThh>`); `account/sign-in-link` always answers 200 `{ sent: true }`.
- Every account POST requires `Origin` equal to the site origin (`new URL(getPublicSiteUrl(ctx)).origin`), else 403 `{ error: "Bad origin" }`.
- No session → 401 `{ error: "Not signed in" }`.
- Buyers are never EmDash users; `Customer.userId` stays unused.
- No `Set-Cookie` from plugin routes.
- Copy: link email subject "Your sign-in link for {siteName}"; expired-link message "This sign-in link has expired or was already used."
- Changeset `"@dashcommerce/core": minor`; the starter is private (no changeset).
- Hand-port starter page changes to the marketplace repo (`/Users/tim/dev/dashcommerce/marketplace`, branch `staging`).

## Review Focus

1. A mail scanner opening the link (GET) must not use it up: only the POST from the page's button signs in. (Task 8, test `verify page GET does not call account/verify`.)
2. Two clicks of one link at once: exactly one session is created. (Task 3, test `a token works once even when verified twice at once`.)
3. `Bob@Example.com` at sign-in and `bob@example.com` at checkout are the same buyer. (Task 3, test `mixed-case email finds the existing customer`.)
4. A signed-in buyer asking for another buyer's order id gets 404, not the order. (Task 5, test `order of another customer is 404`.)
5. Turning the setting off while buyers are signed in shuts every account route at once. (Task 4, test `account routes 404 when accounts are off, even with a session`.)

---

### Task 1: Foundations — token helpers, setting, customer fields, sessions collection

**Files:**
- Create: `packages/core/src/accounts/tokens.ts`
- Modify: `packages/core/src/settings/schema.ts` (add `customerAccountsEnabled` to `SETTINGS_KEYS` and its boolean validation case, default `false`)
- Modify: `packages/core/src/types.ts` (`Customer`: add `accountCreatedAt?: IsoDateTime; lastSignInAt?: IsoDateTime`; add `CustomerSession { id: string; customerId: string; createdAt: IsoDateTime; expiresAt: IsoDateTime }`)
- Modify: `packages/core/src/storage-collections.ts` (add `customer_sessions: { indexes: ["customerId", "expiresAt"] }`)
- Test: `packages/core/test/accounts-tokens.test.ts`

**Interfaces:**
- Produces: `newToken(): string` (43-char base64url), `hashToken(token: string): Promise<string>` (64 hex chars), `normalizeEmail(email: string): string`, `accountsEnabled(ctx: PluginContext): Promise<boolean>` (reads `settings:customerAccountsEnabled`, true only when `=== true`), constants `SIGN_IN_TTL_MS = 15 * 60_000`, `SESSION_TTL_MS = 30 * 24 * 3_600_000`, `ACCOUNT_COOKIE = "dashcommerce_account"`.

- [ ] **Step 1: Write the failing test**

```ts
it("makes unguessable tokens and stable hashes", async () => {
	const a = newToken(), b = newToken();
	expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
	expect(a).not.toBe(b);
	expect(await hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
	expect(await hashToken(a)).toBe(await hashToken(a));
});
it("normalizes emails", () => expect(normalizeEmail("  Bob@Example.COM ")).toBe("bob@example.com"));
it("accounts are off unless the setting is exactly true", async () => {
	expect(await accountsEnabled(ctxWithKv({}))).toBe(false);
	expect(await accountsEnabled(ctxWithKv({ "settings:customerAccountsEnabled": "true" }))).toBe(false);
	expect(await accountsEnabled(ctxWithKv({ "settings:customerAccountsEnabled": true }))).toBe(true);
});
```
(`ctxWithKv` builds a context with `makeRouteContext` from `test/helpers/route-harness.ts`.) Also add to the settings schema test: `customerAccountsEnabled` accepts booleans and rejects `"yes"`.

- [ ] **Step 2:** `bun test test/accounts-tokens.test.ts` — Expected: FAIL, module not found.
- [ ] **Step 3:** Implement with `crypto.getRandomValues` and `crypto.subtle.digest("SHA-256", …)`; then the schema, type and collection edits above.
- [ ] **Step 4:** `bun test test/accounts-tokens.test.ts test/settings*.test.ts` — Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): token helpers, setting and storage for buyer accounts`.

### Task 2: Sign-in link email and `account/sign-in-link`

**Files:**
- Create: `packages/core/src/emails/sign-in-link.ts` (+ export from `emails/index.ts`)
- Create: `packages/core/src/routes/account.ts` (route map `accountRoutes`, merged in `sandbox-entry.ts` beside the other route maps)
- Test: `packages/core/test/account-sign-in-link.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces: `composeSignInLink({ siteName, url, minutes }): ComposedEmail`; `sendSignInLink(ctx, email, url): Promise<void>` (no-op without `ctx.email`, logs and swallows send errors); route `account/sign-in-link` (POST, public).

- [ ] **Step 1: Write the failing tests**

```ts
it("emails a link to /account/verify and stores only the hash", async () => {
	const { ctx, sent, kv } = harness({ accounts: true });
	const res = await post(ctx, "account/sign-in-link", { email: "Bob@Example.com" });
	expect(await res.json()).toEqual({ sent: true });
	expect(sent[0].to).toBe("bob@example.com");
	expect(sent[0].subject).toBe("Your sign-in link for Test Store");
	const token = new URL(sent[0].text.match(/https?:\S+/)![0]).searchParams.get("token")!;
	expect(kv.has(`state:signIn:${token}`)).toBe(false);
	expect(kv.get(`state:signIn:${await hashToken(token)}`)).toMatchObject({ email: "bob@example.com" });
});
it("answers the same for unknown, invalid and rate-limited emails", async () => {
	// unknown email: sent; "not-an-email": {sent:true} and nothing sent;
	// second request within 60 s: {sent:true}, still one email
});
it("stops an IP after 10 links in an hour", async () => {
	// 11 different emails from ip 203.0.113.9 → 10 emails sent, all answers {sent:true}
});
it("is 404 when accounts are off", async () => {
	expect((await post(harness({ accounts: false }).ctx, "account/sign-in-link", { email: "a@b.co" })).status).toBe(404);
});
it("needs a same-site Origin", async () => {
	// Origin https://evil.example → 403 { error: "Bad origin" }
});
```

- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement. Validate the email with the same regex as `routes/customer-portal.ts` (`isValidEmail`). Check the IP limit first, then the email limit, then store the token and send. The link base is `getPublicSiteUrl(ctx)`.
- [ ] **Step 4:** Run — Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): buyers can ask for an emailed sign-in link`.

### Task 3: `account/verify` and sessions

**Files:**
- Create: `packages/core/src/accounts/sessions.ts`
- Modify: `packages/core/src/routes/account.ts`
- Test: `packages/core/test/account-verify.test.ts`

**Interfaces:**
- Produces: `consumeSignInToken(ctx, token): Promise<string | null>` (email, or null if unknown/expired/used); `createSession(ctx, customerId): Promise<{ sessionToken: string; expiresAt: string }>`; `readSession(ctx, request: Request): Promise<{ session: CustomerSession; customer: Customer } | null>` (parses `dashcommerce_account` from the `cookie` header, deletes and ignores expired rows); `deleteSession(ctx, request): Promise<void>`; route `account/verify` (POST, public) → 200 `{ sessionToken, expiresAt }` or 400 `{ error: "This sign-in link has expired or was already used." }`.

- [ ] **Step 1: Write the failing tests**

```ts
it("signs in a new buyer and creates their customer record", async () => {
	// request a link for new@example.com, verify its token
	// → 200, sessionToken 43 chars, expiresAt ≈ now + 30 days
	// customer new@example.com exists with ordersCount 0, accountCreatedAt and lastSignInAt set
});
it("mixed-case email finds the existing customer", async () => {
	// seed customer bob@example.com (ordersCount 2); link for "BOB@example.com"; verify
	// → same customer id, ordersCount still 2, accountCreatedAt set
});
it("a token works once even when verified twice at once", async () => {
	const [a, b] = await Promise.all([verify(token), verify(token)]);
	expect([a.status, b.status].sort()).toEqual([200, 400]);
	expect(sessionRows()).toHaveLength(1);
});
it("refuses an expired token", async () => {
	// set the KV entry's expiresAt to the past → 400 with the expired message
});
it("keeps accountCreatedAt on later sign-ins", async () => {
	// two sign-ins → accountCreatedAt unchanged, lastSignInAt moves
});
```

- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement. Consume the token with `getVersioned` then `compareAndDelete`; a failed delete counts as used. Upsert the customer by `normalizeEmail` through the `customers` unique email index. Store the session as `hashToken(sessionToken)` → `CustomerSession`.
- [ ] **Step 4:** Run — Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): a sign-in link signs a buyer in once`.

### Task 4: Session gate, `me`, `profile`, `sign-out`

**Files:**
- Modify: `packages/core/src/routes/account.ts`
- Test: `packages/core/test/account-me.test.ts`

**Interfaces:**
- Produces: `withAccount(handler: (routeCtx, ctx, me: { customer: Customer; session: CustomerSession }) => Promise<Response>, opts?: { post?: boolean })`. It wraps every remaining account route: 404 when accounts are off, 403 on a bad Origin for POST, 401 without a session.
- Produces: routes `account/me` (GET → `{ email, firstName, lastName, acceptsMarketing, accountCreatedAt, lastSignInAt, addresses: CustomerAddress[], defaultShippingAddressId }`), `account/profile` (POST), `account/sign-out` (POST → `{ ok: true }`).

- [ ] **Step 1: Write the failing tests**

```ts
it("me answers 401 without a cookie and the buyer with one", …);
it("an expired session is 401 and is deleted", …);
it("account routes 404 when accounts are off, even with a session", …);
it("profile trims names, caps them at 100 chars and saves acceptsMarketing", …);
it("profile with a foreign Origin is 403 and changes nothing", …);
it("sign-out deletes the session so the cookie stops working", …);
```

- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5:** Commit `feat(core): buyer session gate, profile and sign-out`.

### Task 5: Orders, downloads, subscriptions, billing portal

**Files:**
- Modify: `packages/core/src/routes/account.ts`
- Test: `packages/core/test/account-orders.test.ts`

**Interfaces:**
- Consumes: `toPublicOrder(order)` from `routes/orders-public.ts`; `issueDownloadToken` from `downloads/tokens.ts`; `createBillingPortalSession` from `stripe/checkout-sessions.ts`.
- Produces: `account/orders` (GET `?cursor=` → `{ items: Array<PublicOrderSummary & { id, createdAt }>, cursor, hasMore }`, 20 per page, by `customerId`, `createdAt` desc); `account/order` (GET `?id=`); `account/downloads` (GET → grants by `customerEmail`, each `{ productTitle, fileName, url, usesLeft, expiresAt }`); `account/subscriptions` (GET → by `customerId`); `account/portal` (POST → `{ url }`, return URL `{site}/account`).

- [ ] **Step 1: Write the failing tests**

```ts
it("lists only the buyer's orders, newest first, 20 a page", …);    // 25 own + 3 other customer's
it("order of another customer is 404", …);
it("lists downloads by email with working links", …);              // verifyDownloadToken(url token) succeeds
it("portal is 409 'No billing account yet' without stripeCustomerId", …);
it("portal returns Stripe's url for the buyer's own stripeCustomerId", …); // stub fetch, assert customer param
```

- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5:** Commit `feat(core): buyers see their orders, downloads and subscriptions`.

### Task 6: Saved addresses

**Files:**
- Modify: `packages/core/src/routes/account.ts`
- Test: `packages/core/test/account-addresses.test.ts`

**Interfaces:**
- Produces: `account/addresses` (POST `{ id?, address: Address, makeDefault?: boolean }` → `{ address: CustomerAddress }`; validates the address with the same rules checkout uses for a shipping address); `account/addresses/delete` (POST `{ id }` → `{ ok: true }`). Writes `customer_addresses` and `Customer.defaultShippingAddressId`.

- [ ] **Step 1: Write the failing tests**

```ts
it("saves an address and makes it the default", …);
it("updating another buyer's address id is 404", …);
it("refuses an 11th address with 400 'You can save up to 10 addresses'", …);
it("deleting the default address clears defaultShippingAddressId", …);
```

- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5:** Commit `feat(core): buyers save their addresses`.

### Task 7: Admin — setting toggle, Customers column, customer page

**Files:**
- Modify: `packages/core/src/admin/pages/SettingsPage.tsx` (General tab: checkbox "Customer accounts", description "Let buyers sign in with an emailed link to see their orders, downloads and addresses."; when the config check reports no email provider, an inline warning "Sign-in links need an email provider. Set one up under EmDash → Settings → Email.")
- Modify: `packages/core/src/admin/pages/CustomersPage.tsx` (column "Account": `Since <date>` from `accountCreatedAt`, else "—")
- Modify: `packages/core/src/admin/pages/CustomerDetailPage.tsx` (rows "Account since" and "Last sign-in")
- Test: `packages/core/test/admin-customer-accounts.test.tsx`

- [ ] **Step 1: Write the failing tests** — render the Customers table cell and detail rows with `renderToStaticMarkup` for a customer with and without `accountCreatedAt`; assert "Since 17 Dec 2026" / "—" (the formatter in `admin/kit.tsx` is used, not a new one), and that the Settings page source contains the `customerAccountsEnabled` checkbox.
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5:** Commit `feat(core): the admin shows which customers have accounts`.

### Task 8: Storefront — verify page, account island, sign-out, checkout prefill (starter)

**Files:**
- Create: `packages/core/src/astro/account.ts` (exported from `src/astro/index.ts`)
- Create: `packages/core/src/astro/islands/AccountIsland.tsx`
- Create: `packages/starter/src/pages/account/verify.astro`
- Create: `packages/starter/src/pages/account/sign-out.astro`
- Modify: `packages/starter/src/pages/account/index.astro`
- Modify: `packages/starter/src/pages/checkout.astro`
- Test: `packages/core/test/account-storefront.test.ts`

**Interfaces:**
- Produces: `ACCOUNT_COOKIE`; `accountCookieOptions(url: URL, expiresAt: string): { httpOnly: true; sameSite: "lax"; path: "/"; secure: boolean; expires: Date }` (`secure` iff `url.protocol === "https:"`); `verifySignIn(origin: string, token: string): Promise<{ ok: true; sessionToken: string; expiresAt: string } | { ok: false; message: string }>` (server-side `fetch` to `${origin}/_emdash/api/plugins/dashcommerce/account/verify` with `Origin: origin`); `accountsEnabledForPage(): Promise<boolean>` (via `getPluginSetting`).
- Page behaviour:
  - `verify.astro` GET shows a "Sign in" button in a POST form carrying the token. POST calls `verifySignIn`, then `Astro.cookies.set(ACCOUNT_COOKIE, …)` and redirects 303 to `/account`; on failure it shows the expired message and the email form.
  - `sign-out.astro` POST forwards the cookie to `account/sign-out`, deletes the cookie, and redirects to `/account`.
  - `account/index.astro`: accounts off → today's copy, unchanged. On but no cookie → the email form (posts to `account/sign-in-link`, then "Check your email for a sign-in link."). Cookie present → `AccountIsland` with sections Orders, Downloads, Subscriptions, Addresses, Profile, and a "Billing & cards" button, plus a sign-out form. A 401 from `account/me` falls back to the email form.
  - `checkout.astro`: when `account/me` succeeds, fill `#email` and the default shipping address unless `dashcommerce:lastContact` or `?email=` already filled them.

- [ ] **Step 1: Write the failing tests**

```ts
it("cookie is Secure on https and not on http", () => {
	expect(accountCookieOptions(new URL("https://shop.example/account/verify"), future).secure).toBe(true);
	expect(accountCookieOptions(new URL("http://localhost:4321/account/verify"), future).secure).toBe(false);
});
it("verify page GET does not call account/verify", () => {
	const page = source("../../starter/src/pages/account/verify.astro");
	// verifySignIn is only reached inside the POST branch
	expect(page).toMatch(/Astro\.request\.method === "POST"[\s\S]*verifySignIn/);
	expect(page.indexOf("verifySignIn(")).toBeGreaterThan(page.indexOf('Astro.request.method === "POST"'));
});
it("AccountIsland shows the email form when me is 401", …); // render with a stubbed fetch
```

- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS); then `cd packages/starter && bunx astro build` — Expected: build succeeds.
- [ ] **Step 5:** Commit `feat(starter): buyer sign-in and account page`.

### Task 9: Changeset, marketplace port, staging check

**Files:**
- Create: `.changeset/buyer-accounts.md` (`"@dashcommerce/core": minor`; what buyers get, the setting, that it needs an email provider, and the cookie name)
- Port to `/Users/tim/dev/dashcommerce/marketplace` (branch `staging`): the same page changes as Task 8. Keep the marketplace's own `SANDBOXED` guard and `MARKETPLACE_CONTACT` copy. Then pack core as the next `0.10.0-preview.N` into `vendor/`, the same way as the earlier preview bumps.

- [ ] **Step 1:** `bun test` in `packages/core` (all pass) and `bunx tsc --noEmit -p packages/core` (clean).
- [ ] **Step 2:** Commit the changeset; open the core PR.
- [ ] **Step 3:** Merge the branch into `preview/staging`, pack, port the pages, push the marketplace `staging` branch, wait for the Railway deploy.
- [ ] **Step 4:** On staging, with Tim's go-ahead to tick "Customer accounts": request a link for a test address, follow it, and check the account page lists order #1001's buyer's orders. Signing in needs the link from Tim's inbox, so Tim does that step.
