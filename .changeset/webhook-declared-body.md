---
"@dashcommerce/core": patch
---

Declare `request.body: "text"` on `checkout/webhook` so Stripe and other providers verify HMAC over the exact payload via `ctx.input`, without requiring the EmDash body-clone patch for webhooks.