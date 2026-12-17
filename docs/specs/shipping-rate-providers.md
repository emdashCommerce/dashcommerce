# Live shipping rate providers

Status: draft for review · Applies to: `@dashcommerce/core` 0.9.x and later · Owner: DashCommerce maintainers

A sibling plugin (print-on-demand first) can quote live rates for the cart items it owns. Core still quotes the merchant's own zone methods for everything else. Existing stores with no registered provider keep the current flat / free / pickup / weight table.

## 1. Registration

Import `@dashcommerce/core/shipping-rate-provider` from a server module (the same pattern as payment providers) and call `registerShippingRateProvider` on import. Add any provider API hosts to `dashcommerce({ allowedHosts })`.

```ts
import { registerShippingRateProvider } from "@dashcommerce/core/shipping-rate-provider";

registerShippingRateProvider({
  id: "pod",
  label: "Printify",
  claimsItems: (items) => items.filter((i) => Boolean(i.variantId)),
  async quoteRates({ items, address, currency }, { http, log }) {
    // return [{ methodId, label, amount: { currency, amount } }]
    return [];
  },
});
```

`claimsItems` returns the subset this provider ships. First registered provider to claim a `lineId` wins. Digital lines are ignored.

## 2. Where it runs

`resolveShippingRates` in `shipping/calculate.ts` is called from:

- `POST /cart/shipping-methods`
- `POST /cart/shipping-method`
- `requoteShipping` (checkout finalize)

`calculateRates` itself stays a pure function of merchant methods. With no providers registered it is the only path, so current shops do not change.

## 3. Mixed carts

- Provider-owned lines → live quotes (`methodId` prefixed `live:{providerId}:…`).
- Remaining physical lines → merchant `calculateRates`.
- Both present → one option per pair, `methodId` `mix:{merchantId}++{liveId}`, amount summed, label `"Standard + POD Ground"`.
- Provider owns the whole cart → live options only.

## 4. Timeouts and cache

Each provider has **2500ms**. Timeout or throw: fall back to merchant `calculateRates` on the full cart (the existing flat rate). Successful quotes are stored in KV as `shipquote:{sha256(cart hash)}` for five minutes. Cart hash covers currency, ship-to country/region/postal, free-shipping coupons, line product/variant/qty/weight, and registered provider ids.

## 5. Checkout drafts

Rates are quotes only. The order is still created in DashCommerce. A POD plugin should open a draft at the print provider after payment; the merchant confirms that draft. Auto-confirm is later.
