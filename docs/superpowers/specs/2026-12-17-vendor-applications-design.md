# Vendor applications: sellers sign up from the storefront

Status: draft for Tim's approval · Date: 2026-12-17 · Builds on the vendor stack (PRs #212–#218, #224, #225) and the marketplace vendors spec (`docs/specs/marketplace-vendors.md`, PR #211)

## Why

Today the operator onboards every vendor by hand from the Vendors page. The marketplace's "Sell with us" page (`/sell`) can only say "Vendors join by invitation" or link to an email address. Someone who wants to sell has no way to sign up, and the operator has no list of people waiting.

The stack already does everything after signup. A vendor who has their **settings link** (`/vendor/settings#token=…`, PRs #217 and #218) can choose a payout country, start Stripe onboarding, add shipping rules and create coupons, and Stripe sends them back to that page. So signup only has to collect an application, decide whether to accept it, and send that link.

## Decisions (Tim's)

1. **Apply and approve is the default.** An applicant fills in a form. The operator approves or declines it on the Vendors page. Approving it sends the vendor their settings link.
2. **Open signup is a setting.** With it on, the form sends the settings link straight away, with no approval step.
3. **The form asks for:** shop name, email, payout country, what they sell, and a website or social link.
4. **Applications are a separate list**, not vendors with a status. Nothing that reads vendors sees an applicant: not the product vendor picker, ready-to-sell, the split, the Vendors table or payouts. An application becomes a vendor only when it is approved.

## Goals

- Anyone can apply to sell from `/sell` on the marketplace.
- The operator sees pending applications in admin and approves or declines each with one click.
- Approval creates the vendor and emails the settings link. From there the existing flow takes over: payout country, Stripe onboarding, shipping rules, then ready to sell.
- An operator can switch to open signup, or close applications.

## Non-goals

- A vendor login or portal. The settings link stays the only way in, as in spec §7.
- Self-service "email me my settings link again". The operator resends it from the Vendors page, as today.
- A CAPTCHA (Turnstile or similar). It can be added if spam gets past the measures below.
- Emailing the operator about new applications. Core has no operator address. The Vendors page shows a count instead.
- Editing an application, or custom form fields.
- The starter template. It has no `/sell` page. Only the marketplace mounts the form.

## Anti-goals: a failure even if it works

- An applicant who was never approved (in approve mode) can be assigned products, be counted as a seller, or get a Stripe account.
- The form's answer reveals whether an email address already belongs to a vendor or an applicant.
- The store's email gets used to send mail to strangers at volume.

## Approaches considered

| | How | Trade-off |
|---|---|---|
| **1. Separate applications list (chosen)** | New `vendor_applications` collection. Approve creates the vendor and sends the settings link. | One new collection, and checking an email against both lists. In return no vendor code changes, and spam stays out of the vendors table. |
| 2. Vendor with a status | `Vendor.application: "pending" \| "declined"`, cleared on approval. | No new collection, but every place that lists or picks vendors must skip applicants. Missing one breaks the main anti-goal. |
| 3. Email the operator only | The form sends a mailto-style email, and the operator creates the vendor by hand. | No storage, but open signup can't work and there is no list in admin. |

Tim chose 1.

## Design

### Setting

`vendorApplications: "approve" | "open" | "closed"`. Default `"approve"`. It goes in `SETTINGS_KEYS` and in the admin-only vendor payout keys, because who may sell is the admin's call. It appears on Settings → Multi-vendor, on the same tab as the platform fee:

- **Approve each application** (default)
- **Anyone can sign up**: the settings link goes out as soon as the form is sent
- **Closed**: the form says the marketplace isn't taking applications

*My call:* "closed" lets an invitation-only marketplace keep today's behaviour.

Applications are open only on a marketplace (`isMarketplace(ctx)`). Elsewhere the routes answer as if the setting were `closed`.

### Data

New storage collection `vendor_applications`. It is declared in `storage-collections.ts` with indexes `email`, `status` and `createdAt`.

```ts
interface VendorApplication {
	id: string;
	shopName: string;        // trimmed, 2–80 chars
	email: string;           // trimmed, lowercased
	payoutCountry?: string;  // ISO-2, checked against the provider's list; unset if the list could not be read
	sells: string;           // "What do you sell?", trimmed, 10–1000 chars
	website: string;         // http(s) URL, at most 300 chars
	status: "pending" | "approved" | "declined";
	vendorId?: string;       // set on approval
	linkEmailed?: boolean;   // set on approval: whether the approval email reached the mail transport
	createdAt: IsoDateTime;
	updatedAt: IsoDateTime;
}
```

No IP address is stored on the application.

### Public routes (no login)

These live in a new `src/routes/vendor-apply.ts`, built like `vendor-settings.ts`:

- `GET vendor/apply` returns `{ mode: "approve" | "open" | "closed", payoutCountries: string[] | null }`. The country list comes from the active provider's `listPayoutCountries`, exactly as `GET vendor/settings` gets it (no operator setting narrows it on this branch). Pull that logic into one shared helper rather than copying it.
- `POST vendor/apply` takes `{ shopName, email, payoutCountry, sells, website, company }`. `company` is the honeypot, explained below.

**What `POST` does, in order:**

1. If mode is `closed` or the store is not a marketplace: 403 `{ error: "This marketplace isn't taking applications right now." }`.
2. If the honeypot `company` is non-empty: answer 202 as if accepted, save nothing and send nothing.
3. Check the limits (next section). Over a limit: 429 with a plain message.
4. Validate each field. On failure: 400 `{ error, field }`, so the form can show the error next to the field. `payoutCountry` must be in the list from `GET`. If the provider cannot be reached, the application is saved without a country. The vendor then picks one on their settings page.
5. **Same answer for every accepted email.** If the email already belongs to a vendor, or to an application of any status, save nothing new and send nothing. Answer exactly as for a new application. This keeps the form from telling anyone who is already a seller.
6. Otherwise save the application as `pending`.
   - **Approve mode:** email the applicant "We got your application" and answer 202 `{ status: "received" }`.
   - **Open mode:** approve at once (see Approval below) and answer 202 `{ status: "received" }`. The form shows the same text in both modes: "Check your email." The answer never says which emails were sent.

*My calls:*
- A declined email can't apply again. The operator can delete the application to let them.
- The website link is required. A shop's Instagram or Etsy page counts. Tim wanted it in order to judge applicants.

### Limits against spam and abuse

All limits are kept in KV, like the customer portal's rate limit:

- **Honeypot:** a text field named `company`, hidden from people and from screen readers (`aria-hidden`, `tabindex="-1"`, `autocomplete="off"`, and positioned off-screen, not `display:none`).
- **Per IP address:** at most 5 applications an hour. The IP is the **last** `x-forwarded-for` entry, the one the host's edge proxy adds, because the first can be anything the client sent. *My call:* check on staging which entry Railway's proxy adds, and adjust if needed. The store-wide cap is the backstop either way. It is hashed with the store's signing secret before it is used as a KV key. Requests with no header share one allowance of 5 an hour. (Changed during the build after a security review: skipping the check let a client avoid it by sending no header.)
- **Store-wide:** at most 100 new applications a day. This bounds the emails the form can cause, in open mode too. Over it: 429 "We're getting a lot of applications today. Please try again tomorrow."
- **Per email:** one application ever. This is the duplicate rule in step 5.

*My calls:* these numbers are constants, not settings. The limits count only **new applications saved**, not every request. That way a person fixing a typo doesn't use up their limit, junk that fails validation can't close the form for everyone, and duplicates and honeypot hits send nothing anyway. The check runs before saving; the counters go up after.

### Approval

`approveApplication(ctx, id)` lives in `src/vendors/applications.ts`. Both the admin route and open mode use it.

1. Load the application. If it is not `pending`, refuse with 409.
2. Create the vendor the same way `POST admin/vendors/item` does when no payment account is given: `name = shopName`, `email`, `payoutCountry` if it is still in the provider's list, `onboardingStatus: "pending"`, and the platform fee left at the store default. Pull the shared part of `createVendor` into a function both callers use.
3. Set a new `settingsLinkNonce`, issue the token, and build `/vendor/settings#token=…`. This is the same code as `postVendorSettingsLink`, pulled into one function.
4. Send the **approval email** (below) instead of the plain settings-link email.
5. Mark the application `approved`, with `vendorId` set.

The new vendor starts **not ready to sell** (`no_payout_account`), so the readiness check and suspend from #213 apply unchanged. Nothing in readiness, the split, shipping or coupons changes.

If sending the email fails, the approval still stands. The application records `linkEmailed: false`, the admin answer includes `emailed: false` and the link (like the "Settings link" button does today), and the approved list shows "Link not emailed". The operator then sends one with the existing Settings link button on the vendor's row.

If a vendor with that email exists by the time of approval (created by hand meanwhile), approval refuses with 409 "A vendor with this email already exists". The operator declines or deletes the application. *My call.*

**Open mode without email.** If the store has no email transport (`!ctx.email`), open mode behaves like approve mode: the application stays pending for the operator. That way nobody becomes a vendor with no way in. *My call.*

`declineApplication(ctx, id)` marks a pending application `declined`. *My call:* no email is sent on decline.

### Emails

All emails use the existing layout (`emails/layout.ts`), with one compose function per email so they can be tested.

1. **Application received** (approve mode, on submit). Subject: "We got your application to sell on {site}". It says the store will look at it and email them when it's decided.
2. **You're approved** (on approval, and at once in open mode). Subject: "You can start selling on {site}". It has the settings link as the button, plus the next steps: choose where you're paid, set up payouts with Stripe, add where you ship. It carries the same "works until {date}, don't forward it" line as today's settings-link email. Write it as a variant of `composeVendorSettingsLink` with its own heading and intro, not a copy.

### After Stripe onboarding

Vendors who start onboarding from their settings page already come back to `/vendor/settings` (`routes/vendor-settings.ts` builds both URLs). This design adds nothing there. The 404 on `/vendor/done`, which is the return URL for admin-generated onboarding links, is being fixed separately in PR #226.

### Admin

All new routes are admin-only for writes, like the other vendor payout routes:

- `GET admin/vendor-applications?status=pending|declined|approved` returns the list, newest first. The default status is `pending`.
- `POST admin/vendor-applications/approve` with `{ id }` returns `{ vendor, url, expiresAt, emailed }`.
- `POST admin/vendor-applications/decline` with `{ id }`.
- `DELETE admin/vendor-applications/item?id=…`

**Vendors page:** an "Applications" section above the vendor table, shown when there are pending applications or the operator opens it. The heading carries the pending count. Each row shows shop name, email, country, what they sell (clamped, expandable), the website as an external link (`rel="noopener nofollow ugc"`, `target="_blank"`), how long ago they applied, and Approve, Decline and Delete buttons. Delete asks for confirmation first. A filter switches to declined or approved. Follow the page's existing patterns: `usePluginAPI`, `useConfirm`, `StatusBadge` and `EmptyState`.

### Storefront

Core adds:

- `src/astro/vendor-apply.ts`: pure form logic (field rules, building the request body, reading errors), tested like `astro/vendor-settings.ts`.
- `src/astro/islands/VendorApplicationIsland.tsx`: the form. On mount it reads `GET vendor/apply`. In closed mode it shows the closed message. Otherwise it shows the five fields, with the country as a `<select>` when a list is available. Errors appear next to their fields. On success the form is replaced with "Thanks. Check your email." It is styled with the same skin variables and classes as `VendorSettingsIsland`.
- `src/astro/components/VendorApplication.astro`, mounted like `VendorSettings.astro`.

In the marketplace (ported by hand, in `/Users/tim/dev/dashcommerce/marketplace`, `staging` branch):

- `src/pages/sell.astro`: the hero's "Apply to sell" goes to `#apply`. The form is mounted in a new section with `id="apply"`. Step 1 of "How it works" says "Apply with the form below; we'll email you when you're approved" (or "you'll get an email straight away" in open mode). The mailto fallback is removed.
- Bump the vendored core tarball once this PR is packed.

### Tests (TDD)

Write these test first, in `packages/core/test/vendor-applications.test.ts` and `vendor-applications-ui.test.ts`, following the style of `vendor-settings.test.ts`:

- `POST vendor/apply`:
  - saves a pending application and sends the received email in approve mode;
  - approves at once in open mode;
  - refuses when closed or not a marketplace;
  - silently drops a submission with the honeypot filled;
  - validates each field;
  - rejects a country outside the provider's list, and saves without a country when the list can't be read;
  - gives the identical answer, and saves and sends nothing, for an existing vendor's email and for a pending or declined applicant's email;
  - enforces the per-IP limit (skipped with no IP) and the store-wide daily limit.
- Approval:
  - creates exactly one vendor that is not ready to sell, with a working settings token, and sends the approval email;
  - refuses a second approval;
  - keeps the approval and returns the link when email fails.
- Decline and delete are admin-only. After a delete, the same email can apply again.
- The form logic in `astro/vendor-apply.ts`.
- The admin applications section renders, and its buttons call the routes.

## Delivery

- Branch `feat/vendor-applications`, stacked on `feat/stripe-connect-webhook-secret` (PR #225). The PR's base is that branch.
- A changeset for `@dashcommerce/core` (minor): "Vendors can apply to sell from the storefront."
- Screenshots: the `/sell` form, the success state, the closed state, the Vendors page Applications section, and the setting on the Multi-vendor tab. They go on an orphan `pr-screenshots/vendor-applications` branch, like #224 and #225 do.
- Not merged. The marketplace page is ported by hand. Deploying to staging waits for Tim's go-ahead.

## Left to the builder

- Exact copy for the form, emails and admin, within the tone of the existing vendor screens.
- Whether the Applications section is a collapsible block or a tab on the Vendors page.
- The KV key names and the shape of the rate-limit record.
