---
"@dashcommerce/core": patch
---

Storefront islands show a readable string when an API answers `{ error: { code, message } }` (for example EmDash 1.7 `STORAGE_INDEXES_NOT_READY`) instead of crashing with React error #31.

Upgrading from pre-0.6.0: `stripe_events` unique-indexes `stripeEventId`. If Stripe webhooks were retried before 0.6.0, duplicate rows in `_plugin_storage` make EmDash 1.7.1 fail that unique index and then refuse every non-GET plugin route (including add-to-cart) with HTTP 503. EmDash materializes indexes before plugin routes, and `plugin:activate` does not run again for an already-installed plugin, so DashCommerce cannot delete those rows itself. Deduplicate, then retry a write (or wait for the next scheduled index sync). Substitute a custom plugin `id` if you did not use `dashcommerce`.

Postgres:

```sql
DELETE FROM _plugin_storage AS dup
WHERE plugin_id = 'dashcommerce'
  AND collection = 'stripe_events'
  AND EXISTS (
    SELECT 1 FROM _plugin_storage AS keep
    WHERE keep.plugin_id = dup.plugin_id
      AND keep.collection = dup.collection
      AND (keep.data)::jsonb->>'stripeEventId' = (dup.data)::jsonb->>'stripeEventId'
      AND (keep.created_at, keep.id) < (dup.created_at, dup.id)
  );
```

SQLite / D1:

```sql
DELETE FROM _plugin_storage
WHERE plugin_id = 'dashcommerce'
  AND collection = 'stripe_events'
  AND rowid NOT IN (
    SELECT MIN(rowid)
    FROM _plugin_storage
    WHERE plugin_id = 'dashcommerce' AND collection = 'stripe_events'
    GROUP BY json_extract(data, '$.stripeEventId')
  );
```
