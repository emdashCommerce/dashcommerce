# Buyer accounts — design

Date: 17 Dec 2026. Tim asked for real store accounts for buyers ("Yes, plan it", then "Just dive in"), so the calls below are mine unless marked as his.

## Why

Today a buyer is an email address. The store's Account page says so: "The email you enter at checkout *is* your account." Buyers find orders by order id, and get billing help through an emailed one-time Stripe link. The admin's Customers list used to call every buyer "Guest", because nothing links a buyer to a login (PR #227 removed that label). Tim wants buyers to be able to have an account, so that a store can know who its returning customers are, and so buyers can see their orders without digging through email.

## Goals

- A buyer signs in with their email: the store emails a one-time link, and following it signs them in on that browser for 30 days. No passwords.
- Signed in, the account page shows their orders (newest first, with status and total), each order's detail, their downloads, their subscriptions, their saved addresses, and a button that opens Stripe's billing portal straight away (no extra email).
- A buyer can edit their name and marketing choice, save, edit and delete addresses, and sign out.
- Checkout fills in a signed-in buyer's email and default shipping address.
- The admin's Customers list and customer page show whether a customer has an account, since when, and their last sign-in.
- A store turns this on in Settings. It is off until turned on, so no store changes without the operator choosing it.

## Non-goals

- Passwords, social sign-in, passkeys.
- Buyers as EmDash users. EmDash users are the site's staff; buyers stay in DashCommerce's own `customers` collection.
- Vendor sign-in. The vendor self-signup work can reuse the token helpers here later; this plan doesn't build it.
- Deleting an account from the storefront (the operator can still delete a customer). A later change.
- Merging two customer records (different emails, same person).
- The sandboxed edition. The account page already returns 404 there; this stays native-only.

## Anti-goals

- Anything that tells a stranger whether an email has an account or has ordered.
- Anything that only works because of DashCommerce's local EmDash patch.

## Constraints found in the code

- A plugin route can only send `Set-Cookie` because of the local EmDash patch (`patches/emdash@1.8.0.patch`, the route-dispatch hunk). EmDash's own raw-response path strips it. So **the storefront sets the session cookie**, using Astro's `cookies` API in a server-rendered page, and plugin routes only read the cookie from the request. Reading request headers works on any EmDash.
- The storefront's server code can read plugin settings (`getPluginSetting`) but not plugin storage. So the storefront's verify page calls the plugin's `account/verify` route over HTTP on its own origin, and gets the session token back in the JSON reply.
- `RouteContext.user` is only set for staff on private routes, so buyer routes are `public: true` and check the buyer's session themselves.
- `ctx.kv` has `getVersioned` and `compareAndDelete`, which makes "use this link once" race-safe.
- `ctx.email` is missing when no email provider is set up. Then sign-in links can't be sent, and the Settings toggle says so.
- `customer_addresses` storage already exists (indexed by `customerId`) but nothing writes it yet. `Customer` already has `defaultShippingAddressId` / `defaultBillingAddressId`, also never set.

## Approaches considered

1. **Buyers as EmDash users** (EmDash's own magic link and sessions). Rejected: buyers would appear on the staff Users page with an admin role, and plugins have no API to create them or read their session on public routes.
2. **Plugin routes set the cookie themselves.** Rejected: it depends on the local EmDash patch and breaks on an unpatched or newer EmDash.
3. **Plugin issues, storefront sets (chosen).** The plugin owns sign-in tokens, sessions and all account data. The storefront's verify page is the only place that sets or clears the cookie. Works on stock EmDash.

## How it works

**Sign-in link.** `POST account/sign-in-link {email}`. It always answers `{sent: true}`, whether or not the email is known, sent, or rate-limited. It sends at most one link per email per 60 seconds, and at most 10 per IP address per hour (`requestMeta.ip`; no IP limit when the host gives none). The link is `{site}/account/verify?token=<token>`. The token is 32 random bytes, base64url-encoded. Only its SHA-256 hash is stored, in KV at `state:signIn:<hash>` as `{ email, expiresAt }`, and it lasts 15 minutes. A link works for any email, so a first-time visitor can make an account without ordering first.

**Verify.** `GET /account/verify?token=…` on the storefront shows a "Sign in" button and does nothing else. Email security scanners open links in emails, and a GET that signed in would burn the one-time link before the buyer clicks it. The button POSTs the token back to the same page. The page server-side calls `POST account/verify {token}`. The plugin removes the token with `compareAndDelete`, so each token works once. It then finds or creates the customer by email (a new one gets `ordersCount: 0`), sets `accountCreatedAt` if it is empty and `lastSignInAt` to now, and creates a session. It returns `{ sessionToken, expiresAt }`. The page sets the cookie and redirects to `/account`. An expired, used or unknown token shows "This sign-in link has expired or was already used" and the email form again.

**Session.** The cookie is `dashcommerce_account`: `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` (30 days), plus `Secure` when the page is served over https. Its value is a random session token. The `customer_sessions` storage collection holds the token's SHA-256 hash as the id, plus `customerId`, `createdAt` and `expiresAt`. An expired session is deleted when it is next read. Sign-out deletes the session row, then the page clears the cookie.

**Account routes.** All are `public: true` and answer 401 `{ error: "Not signed in" }` without a valid session. Each POST also requires an `Origin` header that matches the site's origin, or it answers 403. SameSite=Lax already covers most cross-site posts; the Origin check closes the rest.

| Route | Does |
|---|---|
| `GET account/me` | Customer: email, names, marketing choice, account dates, addresses, default shipping address id |
| `POST account/profile` | Sets first name, last name (each ≤ 100 chars) and `acceptsMarketing` |
| `GET account/orders?cursor=` | The buyer's orders, newest first, 20 at a time, as `PublicOrderSummary` plus `id` and `createdAt` |
| `GET account/order?id=` | One order, only if `order.customerId` is the buyer's; otherwise 404 |
| `GET account/downloads` | Download grants whose `customerEmail` is the buyer's email, with fresh signed links |
| `GET account/subscriptions` | Subscriptions whose `customerId` is the buyer's |
| `POST account/portal` | Creates a Stripe billing-portal session for the buyer's `stripeCustomerId` and returns `{ url }`. Answers 409 `{ error: "No billing account yet" }` when there is none |
| `POST account/addresses` | Creates or updates an address (`id` optional) and can make it the default shipping address. At most 10 addresses per buyer |
| `POST account/addresses/delete` | Deletes the buyer's own address, and clears the default if it pointed there |
| `POST account/sign-out` | Deletes this session |

EmDash matches route keys exactly, so ids go in the query string or the body.

**Orders link by `customerId`**, which checkout already sets from the email. A buyer's past guest orders under the same email are theirs as soon as they sign in. Nothing needs migrating.

**Checkout.** When signed in, checkout fills the email and the default shipping address, unless the buyer has typed something. The buyer can still change the email; an order under another email belongs to that other customer.

**Admin.**
- `Customer` gains `accountCreatedAt?` and `lastSignInAt?`.
- The Customers list gets an "Account" column: "Since 17 Dec 2026" or "—".
- The customer page shows both dates.
- Settings → General gets a "Customer accounts" checkbox (setting `customerAccountsEnabled`, default `false`). Next to it is a note when no email provider is set up.
- While the setting is off, every account route answers 404, and the storefront Account page keeps today's email-only copy.

**Emails.** A new "Your sign-in link" template, `composeSignInLink({ siteName, url, minutes: 15 })`, in the same shape as the other templates. It says the link expires in 15 minutes and can be ignored if the reader didn't ask for it.

## Left to the builder

The account page's layout and wording within the starter's existing styles; the order list's empty state; how errors show in the island.
