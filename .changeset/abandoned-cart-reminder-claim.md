---
"@dashcommerce/core": patch
---

Claim an abandoned cart reminder before contacting the email provider. Concurrent scans and uncertain delivery responses cannot send a second reminder for the same cart, and scans no longer overwrite newer cart changes.
