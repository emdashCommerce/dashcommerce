# Extension API

Status: draft for review · Applies to: `@dashcommerce/core` 0.9.x and later · Owner: DashCommerce maintainers

Authorised sibling plugins (print-on-demand first) read orders and variants, and mark an order fulfilled, through these routes. They are not storefront routes and they are not the admin session API.

## 1. In-process plugin calls

One EmDash plugin cannot invoke another plugin's routes in-process.

- `PluginContext` has no `invokeRoute` (or sibling-plugin handle).
- `PluginManager.invokeRoute(pluginId, routeName, …)` exists on the **host** only. Sandboxed plugins do not receive it.
- Editor panels, editor actions and MCP tools on a plugin may bind only to **that same plugin's** private POST routes.

A `@dashcommerce/pod` plugin therefore calls DashCommerce over HTTP, the same way a webhook client would.

## 2. Auth

All extension routes are `public: true` (no EmDash session, no CSRF header) and require a shared secret stored in settings:

| | |
|---|---|
| Setting | `settings:extensionSecret` |
| Admin | Settings → Extensions. Admins generate or paste a secret (at least 16 characters), copy it, then save. |
| Header | `X-DashCommerce-Extension-Secret: <secret>` |
| Alternative | `Authorization: Bearer <secret>` |

Until the secret is set, every extension route answers **503** `extension_secret_not_configured`. A wrong or missing secret answers **401** `unauthorized`. Comparison is constant-time.

Editors cannot change this setting.

## 3. Events outbox

Collection `integration_events` (unique index on `eventId`). Core writes after the matching order mutation; a second write with the same `eventId` is a no-op.

| Event | When | `eventId` |
|---|---|---|
| `order.paid` | Paid order persisted (`orders/create.ts`), including webhook retries | `order:{orderId}:paid` |
| `order.cancelled` | Admin (or equivalent) sets status to `cancelled` | `order:{orderId}:cancelled` |
| `order.refunded` | A succeeded refund is recorded | `order:{orderId}:refund:{refundId}` |
| `order.refunded` | Admin marks the order `refunded` / `partially-refunded` without a refund row | `order:{orderId}:status:refunded` |

Payloads are small (order number, status, money). Fetch the order for addresses and line items.

Existing shops keep working: missing collection, missing secret, and missing `tracking` on old order rows are all tolerated.

## 4. Routes

Prefix: `/_emdash/api/plugins/dashcommerce/`. Route names are exact-match; ids are query parameters.

| Method | Route | Purpose |
|---|---|---|
| GET | `/extension/orders/item?id=` | Order plus line items (variantId, sku, attributes, qty, money) and shipping/billing addresses |
| GET | `/extension/orders?since=&cursor=&limit=` | Orders whose `updatedAt` is `>= since` (ISO-8601), oldest first |
| GET | `/extension/events?since=&cursor=&limit=&type=&orderId=` | Outbox rows. `type` is `order.paid`, `order.cancelled` or `order.refunded` |
| GET | `/extension/products/variants?productId=&cursor=` | All variants for a product (including inactive), for provider catalog mapping |
| POST | `/extension/orders/fulfill` | Body `{ orderId, trackingNumber?, trackingCarrier?, trackingUrl? }`. Moves the order to `completed` through the same status rules as the admin page, so the review-request email still fires. Tracking is stored on the order. |

Fulfilment of an already-`completed` order is a self-transition: tracking is updated, the review email is not sent again. Illegal transitions (for example `on-hold` → `completed`) return **400**. Missing orders return **404**.

## 5. Provider drafts (Printify and similar)

Core does not submit the order to the print provider.

1. Extension sees `order.paid`.
2. Extension GET `/extension/orders/item` and `/extension/products/variants`.
3. Extension creates a **draft** order at the provider (merchant approves there; auto-confirm is later).
4. When the provider ships, the extension POST `/extension/orders/fulfill` with tracking.

Line items already carry `variantId`, `sku`, `attributes`, `quantity` and the order carries `shippingAddress`. That is the surface a draft needs. Auto-confirm is out of scope here.

## 6. Backwards compatibility

- Simple products, unpaid carts and shops without an extension secret are unchanged.
- `Order.tracking` is optional. Old rows have none.
- `orders.updatedAt` is now indexed so `since=` can use it; existing stores pick the index up on EmDash's storage sync.
- Admin **Mark fulfilled** may also send tracking fields; behaviour of status-only updates is unchanged.
