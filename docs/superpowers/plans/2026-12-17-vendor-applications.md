# Vendor Applications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Would-be vendors apply to sell from the storefront. The operator approves or declines each application on the Vendors page, or the store can let anyone sign up. Approval creates the vendor and emails their settings link.

**Architecture:** A new `vendor_applications` collection. The public routes `vendor/apply` (GET and POST) live in a new route file. `src/vendors/applications.ts` holds approve and decline, shared by the admin routes and open mode. It reuses the existing ways to create a vendor and issue a settings link, pulled out of `admin-api.ts`. The storefront gets an island, built like `VendorSettingsIsland`, mounted on the marketplace's `/sell`.

**Tech Stack:** TypeScript, Bun test, EmDash plugin routes and storage, Astro and React islands.

**Spec:** `docs/superpowers/specs/2026-12-17-vendor-applications-design.md`

Work in `/Users/tim/dev/dashcommerce/core-vendor-applications/packages/core` on branch `feat/vendor-applications`. Run tests with `bun test <file>` from that folder.

## Global Constraints

- Setting `vendorApplications: "approve" | "open" | "closed"`, default `"approve"`, admin-only (add it to `VENDOR_PAYOUT_SETTINGS_KEYS`).
- Applications open only when `isMarketplace(ctx)` and the mode is not `closed`.
- Fields: `shopName` 2–80 chars; `email` lowercased; `payoutCountry` ISO-2 in the active provider's list; `sells` 10–1000 chars; `website` http(s) URL of at most 300 chars, required. All are trimmed.
- Limits: 5 new applications an hour per IP; 100 new applications a day store-wide. Only saved applications count. The IP is the **last** `x-forwarded-for` entry, hashed with HMAC before it is used as a KV key. No header means no per-IP check.
- The honeypot field is `company`. When it is filled: 202, nothing saved, nothing sent.
- An email that already belongs to a vendor or to any application gets the identical 202 `{ status: "received" }`, with nothing saved and nothing sent.
- Open mode without `ctx.email`: the application stays pending.
- No email on decline. A declined email can't apply again until its application is deleted.
- Commits: conventional `feat(core): …`. No attribution lines. Never squash, never merge, never `npm publish`.

## Review Focus

1. **Mixed-case or padded email** (`" Ada@Shop.com "`) against an existing vendor whose email is lowercase. The duplicate rule must still match, so compare lowercased and trimmed. Test in Task 3.
2. **The provider can't be reached** while applying. The application is saved without a country, and approval creates a vendor with no `payoutCountry`. Test in Tasks 3 and 4.
3. **The same application approved twice** (a double click, or two admins). Exactly one vendor is created and the second call gets 409. Test in Task 4.
4. **A spoofed `x-forwarded-for`** with a fresh first entry on every request. The limit keys on the last entry, so the sixth request from the same proxy-added IP is still refused. Test in Task 3.
5. **A `javascript:` or overlong website.** It is refused at the trust boundary, so the admin link can never run script. Test in Task 3.

---

### Task 1: Data, setting and shared helpers

**Files:**
- Modify: `src/types.ts` (add `VendorApplication` next to `Vendor`)
- Modify: `src/storage-collections.ts` (`vendor_applications: { indexes: ["email", "status", "createdAt"] }`)
- Modify: `src/settings/schema.ts` (key, enum constant, parse case)
- Modify: `src/routes/admin-api.ts:218` (admin-only key); pull out `createVendorRecord` and `sendSettingsLink`
- Modify: `src/vendors/payout-country.ts` (move `activeProvider` here from `routes/vendor-settings.ts`, and add `listActivePayoutCountries`)
- Modify: `src/routes/vendor-settings.ts` (use the moved helpers)
- Test: `test/vendor-applications.test.ts` (new)

**Interfaces:**
- Produces:
  - `interface VendorApplication { id; shopName; email; payoutCountry?; sells; website; status: "pending"|"approved"|"declined"; vendorId?; linkEmailed?; createdAt; updatedAt }`
  - `VENDOR_APPLICATION_MODES = ["approve","open","closed"] as const`, `type VendorApplicationMode`
  - `vendorApplicationMode(ctx): Promise<VendorApplicationMode>` in `src/vendors/applications.ts` returns `"closed"` when not a marketplace, otherwise the KV value, default `"approve"`.
  - `activeProvider(ctx): Promise<{ id: string; provider: PaymentProvider | null; credentials: PaymentProviderCredentials | null }>`
  - `listActivePayoutCountries(ctx): Promise<readonly string[] | null>`: null means the provider can't say, `[]` means it couldn't be asked. This is the same logic as `getSettings` today.
  - `createVendorRecord(ctx, { name, email, payoutCountry? }): Promise<Vendor>` saves the vendor the same way `createVendor` does with no payment account. `createVendor` calls it.
  - `sendSettingsLink(ctx, vendorId, compose?: "settings" | "approved"): Promise<{ vendor: Vendor; url: string; expiresAt: number; emailed: boolean } | null>` is the body of `postVendorSettingsLink`, which then calls it.

- [ ] **Step 1: Write failing tests.**
  - `parseSetting("vendorApplications", "open")` is ok.
  - `"sometimes"` is refused with a message listing the three modes.
  - An editor PUT of `vendorApplications` to settings gets 403, and an admin's is saved.
  - `vendorApplicationMode` returns `"approve"` on a Connect marketplace with no KV value, and `"closed"` on Stripe without Connect even when KV says `"open"`.
- [ ] **Step 2:** Run `bun test test/vendor-applications.test.ts`. Expect FAIL.
- [ ] **Step 3:** Implement the interfaces above. The extractions must keep every existing behaviour.
- [ ] **Step 4:** Run `bun test test/vendor-applications.test.ts test/vendor-settings.test.ts test/vendor-payout-country.test.ts`. Expect PASS.
- [ ] **Step 5:** Commit: `feat(core): a setting for how vendors join, and an applications collection`.

### Task 2: Emails

**Files:**
- Create: `src/emails/vendor-application.ts`
- Modify: `src/emails/vendor-settings-link.ts` (add a `variant` to compose)
- Modify: `src/emails/index.ts` (export, and list in the header comment)
- Test: `test/vendor-applications.test.ts`

**Interfaces:**
- Produces:
  - `composeApplicationReceived({ shopName, siteName }): ComposedEmail`
  - `sendApplicationReceived(ctx, application): Promise<boolean>`
  - `composeVendorSettingsLink({ …, variant?: "settings" | "approved" })`. With `"approved"`, the subject is `You can start selling on ${siteName}`. The body lists the next steps (choose where you're paid, set up payouts, add where you ship) and keeps the "works until … do not forward it" line.

- [ ] **Step 1: Write failing tests.**
  - The received email's subject is `We got your application to sell on Shop`, and its text names the shop.
  - The approved variant's subject is `You can start selling on Shop`, and its HTML has the link once and escapes `<b>` in the shop name.
  - The default variant's subject is unchanged: `Your seller settings on Shop`.
- [ ] **Step 2:** Run the tests. Expect FAIL.
- [ ] **Step 3:** Implement. The send functions follow `sendVendorSettingsLink`: no transport or a send error returns false and logs a warning.
- [ ] **Step 4:** Run the tests. Expect PASS.
- [ ] **Step 5:** Commit: `feat(core): emails for a received and an approved vendor application`.

### Task 3: Public `vendor/apply` routes

**Files:**
- Create: `src/routes/vendor-apply.ts` (`vendorApplyRoutes`)
- Modify: `src/vendors/applications.ts` (`parseApplication`, the limits)
- Modify: `src/sandbox-entry.ts` (spread `vendorApplyRoutes` after `vendorSettingsRoutes`)
- Test: `test/vendor-applications.test.ts`

**Interfaces:**
- Consumes: `vendorApplicationMode`, `activeProvider`, `listActivePayoutCountries` and `checkPayoutCountry` (Task 1); `sendApplicationReceived` (Task 2); `approveApplication` (Task 4). Write Task 4's function first if you are working in order, or stub it and finish it in Task 4.
- Produces:
  - `parseApplication(input): { ok: true; value: Omit<VendorApplication,"id"|"status"|"createdAt"|"updatedAt"> } | { ok: false; field: string; error: string }`. It does not check the country against the provider.
  - Routes:
    - `GET vendor/apply` returns `{ mode, payoutCountries }`.
    - `POST vendor/apply` returns 202 `{ status: "received" }`, or 400 `{ error, field }`, or 403 `{ error }`, or 429 `{ error }`.

- [ ] **Step 1: Write failing tests**, using the `store()` and `call` harness pattern from `vendor-settings.test.ts`, with the headers passed through:
  - **approve mode:** one pending row, one email to the applicant with the received subject, 202.
  - **open mode:** one vendor, an approved row with `vendorId`, one email with the approved subject.
  - **open mode without `ctx.email`:** the row stays pending and no vendor is created.
  - **closed, and Stripe without Connect:** 403 with `This marketplace isn't taking applications right now.`
  - **honeypot `company: "x"`:** 202, no rows, no mail.
  - **fields:** each bad field gives 400 with that `field`. Cases: a 1-char shop name, `"not-an-email"`, a 9-char `sells`, `website: "javascript:alert(1)"`, a 301-char website, and country `"ZZ"` when the provider pays in `["KE","NG"]`.
  - **provider unreachable** (`UNREACHABLE`): 202 and the row has no `payoutCountry`.
  - **duplicates:** `" V1@Example.com "` (existing vendor v1), a pending email, and a declined email each give the same body as a new one, add no new row and send no mail.
  - **per-IP limit:** the sixth new application in an hour with `x-forwarded-for: "1.2.3.<n>, 9.9.9.9"` (n varies) gets 429. With no header, ten all succeed. After `setSystemTime` moves an hour on, it is allowed again.
  - **store-wide limit:** the 101st new application in a day gets 429, using distinct IPs.
  - **what counts:** a 400 or a duplicate doesn't count toward either limit.
- [ ] **Step 2:** Run `bun test test/vendor-applications.test.ts`. Expect FAIL.
- [ ] **Step 3:** Implement the route in the order the spec gives: closed, honeypot, limits check, parse, country, duplicate, save, email or approve, then count. Limit counters live in KV under `state:vendorApply:ip:<hmac>` and `state:vendorApply:day:<YYYY-MM-DD>`, holding timestamps or a count. Hash with `hmacHex(getOrCreateSigningSecret(ctx, "state:vendorApplySecret"), ip)`.
- [ ] **Step 4:** Run the tests. Expect PASS.
- [ ] **Step 5:** Commit: `feat(core): anyone can apply to sell from the storefront`.

### Task 4: Approval and the admin routes

**Files:**
- Modify: `src/vendors/applications.ts`
- Modify: `src/routes/admin-api.ts` (routes next to the `admin/vendors*` ones)
- Test: `test/vendor-applications.test.ts`

**Interfaces:**
- Consumes: `createVendorRecord`, `sendSettingsLink(ctx, id, "approved")`, `findVendorByEmail`.
- Produces:
  - `approveApplication(ctx, id): Promise<{ ok: true; vendor; url; expiresAt; emailed } | { ok: false; status: 404 | 409; error }>`. 409 covers a non-pending application and an email that is now a vendor's (`A vendor with this email already exists`). It re-checks the country with `checkPayoutCountry`, and drops the country on anything but ok. Flip the status with compare-and-set (`getVersioned`/`compareAndSet` as in `updateVendor`) **before** creating the vendor, so two approvals create one vendor.
  - `declineApplication(ctx, id): Promise<{ ok: true } | { ok: false; status: 404 | 409; error }>`
  - Routes (writes are admin-only, and all require `requireVendorRoutesEnabled`):
    - `GET admin/vendor-applications?status=` (editor can read) returns `{ items, pending }`, where `pending` is the count.
    - `POST admin/vendor-applications/approve {id}`
    - `POST admin/vendor-applications/decline {id}`
    - `DELETE admin/vendor-applications/item?id=`

- [ ] **Step 1: Write failing tests.**
  - Approve creates one vendor with `onboardingStatus: "pending"`. `GET vendor/settings` with the emailed token answers 200 with `sellBlock: "no_payout_account"`.
  - Approve sends one approved-subject email.
  - A second approve gets 409 and the vendor count is still 1.
  - Approve when the email became a vendor's gets 409.
  - When the mail send throws, approve answers 200 `emailed: false` with a `url`, and the row has `linkEmailed: false`.
  - Decline, then a new `POST vendor/apply` with that email, adds no row. Delete, then apply, adds one.
  - An editor's approve, decline or delete gets 403.
  - The list defaults to pending, newest first.
- [ ] **Step 2:** Run the tests. Expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `bun test`, the whole suite. Expect PASS.
- [ ] **Step 5:** Commit: `feat(core): the operator approves or declines vendor applications`.

### Task 5: Admin screens

**Files:**
- Modify: `src/admin/pages/SettingsPage.tsx` (a `vendorApplications` select in the `connect` group, below the platform fee)
- Modify: `src/admin/pages/VendorsPage.tsx` (an Applications section above the table)
- Create: `src/admin/vendor-applications.ts` (pure helpers: `applicationAge(createdAt, now): string`, `APPLICATION_MODE_LABELS`)
- Test: `test/vendor-applications-ui.test.ts`

**Interfaces:**
- Consumes: the Task 4 routes.

- [ ] **Step 1: Write failing tests.**
  - `applicationAge` gives `"just now"`, `"3 hours ago"` and `"2 days ago"`.
  - `APPLICATION_MODE_LABELS` has exactly the three modes, with the labels `Approve each application`, `Anyone can sign up` and `Closed`.
- [ ] **Step 2:** Run the tests. Expect FAIL.
- [ ] **Step 3:** Build the section, following the page's own `usePluginAPI`, `useConfirm`, `StatusBadge` and `EmptyState`.
  - The heading reads `Applications (N)`, and it has a status filter.
  - Each row shows shop, email, country, `sells` (clamped to 3 lines with a "More" toggle), the website (`rel="noopener nofollow ugc"`, `target="_blank"`), and the age.
  - Each row has Approve, Decline and Delete. Delete asks for confirmation.
  - After approve, show the link with a copy button when `emailed` is false, and refresh both lists.
  - Approved rows with `linkEmailed: false` show a "Link not emailed" badge.
- [ ] **Step 4:** Run `bun test` and `bunx tsc --noEmit -p .`. Expect PASS.
- [ ] **Step 5:** Commit: `feat(core): applications on the Vendors page and the signup setting`.

### Task 6: Storefront form

**Files:**
- Create: `src/astro/vendor-apply.ts`
- Create: `src/astro/islands/VendorApplicationIsland.tsx`
- Create: `src/astro/components/VendorApplication.astro`
- Test: `test/vendor-applications-ui.test.ts`

**Interfaces:**
- Consumes: `payoutCountryOptions` from `astro/vendor-settings.ts`; `GET` and `POST vendor/apply`.
- Produces:
  - `applicationPayload(form: Record<string,string>): { body } | { field; error }`. This is the browser-side copy of the field rules. It shares limits with `parseApplication` through a `APPLICATION_LIMITS` constant exported from `src/vendors/applications.ts`, re-declared in the astro file with a test asserting the two are equal, in the same way the minor-units copy is tested.
  - `applyResultView(status, body): { kind: "done" } | { kind: "error"; field?: string; message: string }`

- [ ] **Step 1: Write failing tests.**
  - `applicationPayload` trims fields and lowercases the email.
  - A missing website gives `{ field: "website" }`.
  - A 202 maps to `done`. A 400 maps to `error` with its field. A 429 or 403 maps to `error` with no field and the server's message.
  - The limits copy equals the server's.
- [ ] **Step 2:** Run the tests. Expect FAIL.
- [ ] **Step 3:** Build the island.
  - On mount it calls GET. In closed mode it shows the closed message.
  - The country field is a `<select>` from `payoutCountryOptions` (hidden when that returns null).
  - The honeypot `company` is off-screen with `aria-hidden` and `tabIndex={-1}`.
  - Each error is tied to its field with `aria-describedby`.
  - On success the form is replaced with `Thanks. Check your email.`
  - Styling uses the skin variables `VendorSettingsIsland` uses.
- [ ] **Step 4:** Run `bun test` and the typecheck. Expect PASS.
- [ ] **Step 5:** Commit: `feat(core): a vendor application form for the storefront`.

### Task 7: Changeset, marketplace port, screenshots, PR

**Files:**
- Create: `.changeset/vendor-applications.md` (`"@dashcommerce/core": minor`, "Vendors can apply to sell from the storefront…")
- Marketplace (`/Users/tim/dev/dashcommerce/marketplace`, `staging` branch): `src/pages/sell.astro`, and the vendored core tarball plus the `package.json` reference.

- [ ] **Step 1:** Add the changeset and commit.
- [ ] **Step 2:** Pack core (`bun pm pack` in `packages/core`, version `0.10.0-preview.11`, following how preview.10 was made). Vendor the tarball into the marketplace `staging` branch.
- [ ] **Step 3:** In `sell.astro`, mount `<VendorApplication />` in a `<section id="apply">`, point the hero "Apply to sell" at `#apply`, rewrite step 1's copy, and drop the mailto fallback. Run the marketplace locally (`bun run dev`) against a local DB. Never the live one.
- [ ] **Step 4:** Take screenshots:
  - the `/sell` form;
  - a field error;
  - the success state;
  - the closed state;
  - the Vendors page Applications section;
  - the setting on the Multi-vendor tab.

  Push them to an orphan branch `pr-screenshots/vendor-applications`.
- [ ] **Step 5:** Push `feat/vendor-applications` and open a PR with base `feat/stripe-connect-webhook-secret`. The body covers the summary, the decisions, the screenshots, and a note that it's not merged and not deployed. Commit the marketplace change on `staging`, but don't push or deploy until Tim says so.
