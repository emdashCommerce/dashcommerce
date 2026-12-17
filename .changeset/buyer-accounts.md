---
"@dashcommerce/core": minor
---

Buyer accounts. Buyers sign in to the store with a one-time link emailed to them, with no password, and stay signed in on that browser for 30 days. The account page lists their orders with details, downloads, subscriptions and saved addresses, has a profile form, and opens Stripe's billing portal directly. Orders placed before signing up under the same email show up automatically, and checkout fills in a signed-in buyer's email and default address.

Off by default: turn on "Customer accounts" under Settings → Customer accounts. Sign-in links need an email provider (EmDash → Settings → Email); the settings page warns when none is set.

The session cookie is `dashcommerce_account` (HttpOnly, SameSite=Lax, Secure on https). The storefront's `/account/verify` page sets it; plugin routes only read it. New pages in the starter: `src/pages/account/verify.astro` and `src/pages/account/sign-out.astro`; `account/index.astro` and `checkout.astro` changed. Sites built from an older starter need those copied over.

Behind a proxy such as Railway, set `EMDASH_TRUSTED_PROXY_HEADERS` to the header that carries the client IP, so sign-in requests are limited per IP. Without it, links are limited per email (one a minute) and per store (1,000 an hour).

Also: a Stripe hosted checkout whose email differs in letter case from an existing customer now links to that customer instead of creating a second one.
