---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

Fix Postgres jsonb plugin-storage reads that crashed with `JSON.parse("[object Object]")`, and replace checkout country text fields with ISO country dropdowns.
