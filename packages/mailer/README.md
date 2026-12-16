# @dashcommerce/mailer

Send DashCommerce's transactional emails (`composeOrderReceipt`, dunning, abandoned cart, …) through Resend, Postmark, Amazon SES, SMTP, or a console logger. The `send()` input is the same shape EmDash's `ctx.email.send({ to, subject, text, html })` uses, so existing `send*()` helpers in `@dashcommerce/core` stay unchanged.

HTTP adapters use `fetch` only (Cloudflare Workers and Node). SMTP loads `nodemailer` as an optional peer and is Node-only.

## Install

```sh
npm install @dashcommerce/mailer
```

SMTP on Node:

```sh
npm install nodemailer
```

## Wire it to DashCommerce templates

Core composers are pure: they return `{ subject, text, html }`. Send that with this package, or wrap the mailer as EmDash's email surface:

```ts
import { composeOrderReceipt } from "@dashcommerce/core";
import { asEmDashEmail, createMailerFromEnv, sendComposed } from "@dashcommerce/mailer";

const mailer = createMailerFromEnv(process.env);

// 1. Direct: a composed receipt, refund, dunning email, …
await sendComposed(mailer, order.customerEmail, composeOrderReceipt({ order, items, siteName }));

// 2. EmDash plugin context: core's sendOrderReceipt() still calls ctx.email.send
const email = asEmDashEmail(mailer);
await email.send({ to, subject, text, html });
```

`asEmDashEmail` throws on a failed send, which is what core already catches and logs.

## `createMailerFromEnv`

| Variable | Role |
|---|---|
| `MAILER_PROVIDER` | `resend` \| `postmark` \| `ses` \| `smtp` \| `console`. If unset, inferred from the keys below |
| `MAIL_FROM` / `EMAIL_FROM` | From address, e.g. `Shop <noreply@example.com>` |
| `RESEND_API_KEY` | Resend |
| `POSTMARK_SERVER_TOKEN` | Postmark (`POSTMARK_MESSAGE_STREAM` optional, default `outbound`) |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` | Amazon SES v2 via SigV4 (no AWS SDK). `SES_*` aliases and `AWS_SESSION_TOKEN` / `SES_CONFIGURATION_SET` accepted |
| `SMTP_URL` | `smtp://user:pass@host:587`. Or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` |

Empty env in development uses the console transport (the message is printed, nothing is sent). The same happens in production if no provider is set, so a fresh install still boots. An explicit `MAILER_PROVIDER=resend` with no key throws in production.

```ts
import { createMailerFromEnv } from "@dashcommerce/mailer";

const mailer = createMailerFromEnv(process.env);
await mailer.send({ to: "ada@example.com", subject: "Hi", text: "Hi", html: "<p>Hi</p>" });
```

## Adapters

```ts
import {
	createConsoleMailer,
	createPostmarkMailer,
	createResendMailer,
	createSesMailer,
	createSmtpMailer,
} from "@dashcommerce/mailer";

createResendMailer({ apiKey: process.env.RESEND_API_KEY!, from: process.env.MAIL_FROM! });
createPostmarkMailer({ serverToken: process.env.POSTMARK_SERVER_TOKEN!, from: process.env.MAIL_FROM! });
createSesMailer({
	accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
	secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
	region: "eu-west-1",
	from: process.env.MAIL_FROM!,
});
createSmtpMailer({ from: process.env.MAIL_FROM!, url: process.env.SMTP_URL });
createConsoleMailer();
```

Pass `{ fetch }` into the HTTP adapters in tests. Pass `{ transport }` into SMTP to stub `sendMail`.

## EmDash plugin and admin

Register the plugin so store owners can pick a provider in the EmDash admin (Mailer tab). The plugin also registers as EmDash's exclusive `email:deliver` transport (`hooks.email-transport:register`), so **Settings > Email** lists `dashcommerce-mailer` and, when that provider is selected, EmDash auth mail (magic links, invites, password resets) and plugin `ctx.email.send` go through this mailer once:

```ts
import { mailer } from "@dashcommerce/mailer/plugin";

emdash({
  plugins: [mailer()],
});
```

Configure Resend, Postmark, SES, or SMTP on **Plugins > Mailer** (`/_emdash/admin/plugins/dashcommerce-mailer/settings`). If it is the only plugin email transport, EmDash auto-selects it. Otherwise open **Settings > Email** and choose `dashcommerce-mailer`. EmDash's Email settings page labels plugins by id only and has no slot for a config URL, so the Mailer page links back to Settings > Email and states that email is managed by DashCommerce Mailer.

The Mailer **Send test email** button talks to the provider directly. The test button on Settings > Email goes through EmDash's pipeline and lands in the same `email:deliver` handler. Do not call `ctx.email.send` from that handler (EmDash's recursion guard would reject it).

Saved API keys, tokens, and SMTP passwords are encrypted with Web Crypto AES-GCM. Set `DASHCOMMERCE_SECRET_KEY` on the server (or `EMDASH_AUTH_SECRET`, which EmDash already uses). The admin never returns raw secrets: it shows a preview such as `re_••••4x9k` and keeps the saved value if you leave the field blank.

`resolveMailer(storage, env)` builds a mailer from that admin document, then env vars, then the console transport. Pass `ctx.storage` from a plugin route, or wrap it for EmDash's `ctx.email`:

```ts
import { asEmDashEmail, resolveMailer } from "@dashcommerce/mailer";

const { mailer: transport } = await resolveMailer(ctx.storage, process.env, {
  fetch: ctx.http.fetch,
});
const email = asEmDashEmail(transport);
```

Protected admin routes: `GET /settings`, `PUT /settings`, `POST /test` (send a test email). Editors can load settings; only Admins can save or send a test.

## License

MIT
