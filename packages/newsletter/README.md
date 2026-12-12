# @dashcommerce/newsletter

Subscribe an email to a list from an Astro (or any Web `Request`) handler. GudLetter is the default adapter. A generic webhook covers Buttondown, ConvertKit, Mailchimp, or your own endpoint.

The package never talks to Node APIs. It runs on Cloudflare Workers and Node.

## Install

```sh
npm install @dashcommerce/newsletter
```

## Subscribe handler

```ts
import { createNewsletterHandlerFromEnv } from "@dashcommerce/newsletter";

export const POST: APIRoute = async ({ request, locals }) => {
	const env = {
		...process.env,
		...(locals as { runtime?: { env?: Record<string, string> } }).runtime?.env,
	};
	return createNewsletterHandlerFromEnv(env)(request);
};
```

`createNewsletterHandler` accepts JSON `{ email, name?, source?, metadata? }` or a classic form post. It:

- Validates the address
- Treats a filled honeypot (`website`, `_gotcha`, `hp`, …) as success without calling the provider
- Answers **503** with a clear message when no provider is configured (never 500)
- Redirects a non-JS form post back to the referrer with `?newsletter=subscribed` (or `pending` / `already` / `error`)

## GudLetter

Set one of:

| Variable | Use |
|---|---|
| `GUDLETTER_FORM_ENDPOINT` | Public form (`https://gudletter.com/f/<id>` or `…/f/<id>/json`), contacts API (`https://gudletter.com/api/v1/publications/<id>/contacts`), or `https://gudletter.com/api/v1/subscriptions` |
| `GUDLETTER_API_KEY` | Bearer `gl_live_…`. Optional on the public form; required for `POST /subscriptions` |
| `GUDLETTER_PUBLICATION_ID` | Publication UUID. With the API key, the adapter calls `POST /api/v1/subscriptions` |

Public form signups use GudLetter's JSON endpoint:

1. `GET /f/<id>/json` returns `{ token }` (and the fields the form accepts). A URL without `/json` is normalized.
2. After at least 2s (anti-bot), `POST /f/<id>/json` with `Content-Type: application/json`, an `Idempotency-Key` UUID, and `{ email, token, firstName? }`.
3. Pass a pre-fetched `token` on `subscribe()` to skip the GET and the wait (the client already waited).
4. A `400` with `{ code: "retry", token, waitMs }` waits `waitMs` and POSTs once more with the new token and the same key.
5. `200 { ok: true }` is success (same body for a new or existing subscriber). `422` is a validation error. `429` is rate limited; the adapter reads `Retry-After`.

```ts
import { createGudLetterProvider } from "@dashcommerce/newsletter";

const provider = createGudLetterProvider({
	formEndpoint: process.env.GUDLETTER_FORM_ENDPOINT,
	apiKey: process.env.GUDLETTER_API_KEY,
});
await provider.subscribe({ email: "ada@example.com", source: "footer" });
```

## Other providers (webhook)

`POST { email, name?, source?, metadata? }` to any URL:

```sh
NEWSLETTER_WEBHOOK_URL=https://api.buttondown.com/v1/subscribers
NEWSLETTER_WEBHOOK_BEARER=your-token
# or a custom header:
NEWSLETTER_WEBHOOK_HEADER=X-ConvertKit-Api-Secret
NEWSLETTER_WEBHOOK_HEADER_VALUE=…
```

```ts
import { createWebhookProvider } from "@dashcommerce/newsletter";

const provider = createWebhookProvider({
	url: "https://api.buttondown.com/v1/subscribers",
	bearerToken: process.env.BUTTONDOWN_API_KEY,
});
```

Set `NEWSLETTER_PROVIDER=webhook` or `gudletter` when both are present.

## EmDash plugin and admin

```ts
import { newsletter } from "@dashcommerce/newsletter/plugin";

emdash({
  plugins: [newsletter({ allowedHosts: ["hooks.example.com"] })],
});
```

The Newsletter tab stores provider, form endpoint or webhook URL, optional tags, and encrypted `authHeader` / `signingSecret`. Set `DASHCOMMERCE_SECRET_KEY` (or `EMDASH_AUTH_SECRET`) before saving those secrets.

`resolveNewsletterProvider(storage, env)` reads admin settings with env fallback (`GUDLETTER_FORM_ENDPOINT`, `NEWSLETTER_WEBHOOK_URL`, …). `createNewsletterHandlerFromResolved` wires that into `createNewsletterHandler`. The plugin also exposes a public `POST /subscribe` route.

Protected admin routes: `GET /settings`, `PUT /settings`, `POST /test` (GudLetter token handshake, or webhook URL check). Add webhook hosts to `allowedHosts` so `ctx.http.fetch` may call them.

## Direct use

```ts
import { createNewsletterHandler, createGudLetterProvider } from "@dashcommerce/newsletter";

const handle = createNewsletterHandler({
	provider: createGudLetterProvider({ formEndpoint: process.env.GUDLETTER_FORM_ENDPOINT }),
	source: "footer",
});

export const POST: APIRoute = ({ request }) => handle(request);
```

## License

MIT
