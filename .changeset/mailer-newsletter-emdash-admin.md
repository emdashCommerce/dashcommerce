---
"@dashcommerce/mailer": minor
"@dashcommerce/newsletter": minor
"@dashcommerce/starter": patch
---

Mailer and Newsletter now ship EmDash 1.7.1 plugins with admin settings UIs. Store owners can pick a provider, save encrypted credentials (Web Crypto AES-GCM), send a test email or test the newsletter connection, and fall back to env vars. The starter registers both plugins so the Mailer and Newsletter tabs appear on a fresh store. `@dashcommerce/core` is unchanged.
