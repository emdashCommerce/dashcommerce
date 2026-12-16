---
"@dashcommerce/mailer": minor
---

Register DashCommerce Mailer as EmDash's exclusive `email:deliver` transport (`hooks.email-transport:register`) so Settings > Email lists `dashcommerce-mailer` and auth mail uses the store's configured provider. The Mailer admin page shows configured/not status and links to Settings > Email. Existing store sends and encrypted secrets are unchanged.
