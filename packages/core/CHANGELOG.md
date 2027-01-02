# Changelog — @dashcommerce/core

## 0.13.3

### Patch Changes

- [#284](https://github.com/emdashCommerce/dashcommerce/pull/284) [`62c9f7d`](https://github.com/emdashCommerce/dashcommerce/commit/62c9f7dd36db8a34d4f7891bfd5e1ae0c3ca0547) Thanks [@half2me](https://github.com/half2me)! - The coupon settings "limit per customer" and "exclude sale items" now work; both were saved and never read.

  - **Limit per customer** goes by the email address, counted from the orders that used the coupon. A shopper often enters the code before the email, so checkout looks again once it has the address: a coupon that address has used up is taken off, and the shopper gets `409 cart_totals_changed` with the new total to confirm, before anything is charged. When the cart already has the address, `cart/coupon` refuses the code.
  - **Exclude sale items** leaves out lines sold below their compare-at price, for every discount type. The code is refused when nothing in the cart is at full price. The minimum and maximum order still go by the whole cart. Cart lines carry a new optional `onSale`, set with the price.

## 0.13.2

### Patch Changes

- [#267](https://github.com/emdashCommerce/dashcommerce/pull/267) [`77a9d86`](https://github.com/emdashCommerce/dashcommerce/commit/77a9d866f33ba9d3de3cef26cb547cbf480c6df9) Thanks [@moset15](https://github.com/moset15)! - Orders now say which variant was bought. A line's options (size, colour) and SKU were never saved on the order, so the vendor's new-order email, the receipt and the admin order page all showed only the product's name, and `/extension/orders/item` returned an empty `sku` and no `attributes`. Checkout now records both from the variant as it is at that moment, for online and counter sales. The vendor's email, the receipt, the thank-you page and the shopper's account show the options after the name, "Logo tee (Size: M, Colour: Black)", and the admin order page lists them above the SKU. A product without variants keeps its own SKU on the order. The shopper's order routes return `attributes` on each item that has them, but not the SKU; the authenticated `/extension/orders/item` route returns both. Orders placed before this change stay as they were.

## 0.13.1

### Patch Changes

- [#275](https://github.com/emdashCommerce/dashcommerce/pull/275) [`40928b0`](https://github.com/emdashCommerce/dashcommerce/commit/40928b0c5b89c67bb781d6680132e1556ba80092) Thanks [@half2me](https://github.com/half2me)! - Fix the add-to-cart button re-rendering forever on a product page that passes no `variants`. The default was a new empty array on each render, so the effect that copies the prop into state ran, set state and rendered again.

- [#276](https://github.com/emdashCommerce/dashcommerce/pull/276) [`df865fc`](https://github.com/emdashCommerce/dashcommerce/commit/df865fcddd12410aba138b6c407fe6d873d01935) Thanks [@half2me](https://github.com/half2me)! - `extension/orders` and `extension/events` return every row when followed page by page. Both asked storage for 200 rows, of which EmDash returns at most 100, returned the first `limit` of them, and gave the cursor for the next page, so with the default limit of 50 the other rows were never returned; `since` was only applied after the page was read. The time, the order and the limit are now part of the storage query. Pages come oldest change first across the whole list, not only within one page. Discard any cursor saved from an earlier version: the order has changed, so it would resume in the wrong place. Start again from `since` instead.

- [#277](https://github.com/emdashCommerce/dashcommerce/pull/277) [`ea2c031`](https://github.com/emdashCommerce/dashcommerce/commit/ea2c0313ea3daaf01a1467a9545f612c0054415f) Thanks [@half2me](https://github.com/half2me)! - The revenue, top products, top customers and MRR reports count every order, line, customer and active subscription. They asked storage for 1,000 rows, but EmDash returns at most 100 a query, so a store past that saw figures for only part of its orders, without a warning. They now read page by page, as the dashboard revenue widget does.

## 0.13.0

### Minor Changes

- [#272](https://github.com/emdashCommerce/dashcommerce/pull/272) [`421d6f3`](https://github.com/emdashCommerce/dashcommerce/commit/421d6f3e025dd17bae3e952771e3b5c6b3d0d5cb) Thanks [@cavewebs](https://github.com/cavewebs)! - Skins can declare customisation `options` in `dashcommerce-skin.json`. Appearance renders those select and toggle controls from the manifest, and `SkinHead` applies the saved values as HTML `data-*` attributes and CSS tokens so a template that already renders `<SkinHead />` does not need an npm update when a skin adds options.

### Patch Changes

- [#271](https://github.com/emdashCommerce/dashcommerce/pull/271) [`c506255`](https://github.com/emdashCommerce/dashcommerce/commit/c506255826b130a7cd84625321d35d805df316c4) Thanks [@cavewebs](https://github.com/cavewebs)! - Appearance and Settings now include quiet links to skins and extensions on the DashCommerce Marketplace.

## 0.12.2

### Patch Changes

- [#264](https://github.com/emdashCommerce/dashcommerce/pull/264) [`7811d80`](https://github.com/emdashCommerce/dashcommerce/commit/7811d80181a838e072ca38021fe6328b4e2aca9b) Thanks [@moset15](https://github.com/moset15)! - Fix a new shopper's first item disappearing from the cart. Reading the cart no longer starts a session, so a slow read can't replace the cart the shopper has just added to.

- [#255](https://github.com/emdashCommerce/dashcommerce/pull/255) [`439d4fb`](https://github.com/emdashCommerce/dashcommerce/commit/439d4fbce660fddb2741bdc528b5c4785d697424) Thanks [@moset15](https://github.com/moset15)! - Pressing Pay again now stops the shopper's earlier checkout attempt at the provider first, where the provider allows it, so both can't be paid. Core cancels the Stripe card form's PaymentIntent, and calls a provider's new optional `cancelCheckout` for any other checkout; the Stripe adapter expires the Checkout Session. If the earlier attempt is paid or its payment is still going through, `checkout/create-intent` and `checkout/create-session` answer 409 `earlier_payment_processing`, make no new payment, draft, stock hold or free order, and both checkout forms show the new storefront text `checkout.earlierPaymentProcessing`. A provider error lets the new attempt go ahead, with a warning in the log. Core keeps one `attempt:<sessionId>` record per cart session, deleted when that attempt's order is created, or when its Stripe Checkout Session ends without one (expired, a failed bank debit, or a subscription whose first payment is still on its way). The conformance kit checks `cancelCheckout` when a provider has it.

- [#259](https://github.com/emdashCommerce/dashcommerce/pull/259) [`a5369b4`](https://github.com/emdashCommerce/dashcommerce/commit/a5369b46244ceb2e8acee5e608d58991134db828) Thanks [@moset15](https://github.com/moset15)! - Pausing or resuming a Stripe subscription from the admin now saves Stripe's reply to the subscription at once, so the row shows Paused and its Resume button (or Active again) without waiting for the `customer.subscription.updated` webhook. Each pause and resume is its own request to Stripe, so pausing again soon after a resume really pauses; before, Stripe replayed its first answer to the repeated request key. The webhook still updates the row as before. Keep is unchanged: it waits for the webhook, so a repeated Keep reuses its request key.

## 0.12.1

### Patch Changes

- [#257](https://github.com/emdashCommerce/dashcommerce/pull/257) [`9a9d88c`](https://github.com/emdashCommerce/dashcommerce/commit/9a9d88c68feeb7eae88a1c79fb2fd97bbd6f7245) Thanks [@moset15](https://github.com/moset15)! - A late payment for a counter sale attempt that the seller retried, arriving after the retry was paid, now creates an on-hold duplicate order naming the retry's order instead of a second normal one. A counter sale's draft cart now carries `checkoutStartedAt` and a session named by its retry chain (`counter-sale:<first attempt's draft id>`); the counter sale record keeps `retryChain` so a retry of a retry joins the same chain. A separate sale by the same seller is never flagged. The stock hold keeps the seller's session, so a new sale still isn't refused for stock the seller's unpaid attempt holds. Counter sales started before this change are not linked.

- [#258](https://github.com/emdashCommerce/dashcommerce/pull/258) [`7eecfd9`](https://github.com/emdashCommerce/dashcommerce/commit/7eecfd964251d2d373a90f292e94ebca82ef408c) Thanks [@moset15](https://github.com/moset15)! - Switching the cart's currency now drops a shipping option chosen in the old currency. Before, a shopper who chose shipping, emptied the cart and switched currency got a currency mismatch error on every add until they switched back. `cart/shipping-methods` quotes again in the new currency.

- [#256](https://github.com/emdashCommerce/dashcommerce/pull/256) [`559c6ab`](https://github.com/emdashCommerce/dashcommerce/commit/559c6ab333628e095b0a4992c38a93e312810de5) Thanks [@moset15](https://github.com/moset15)! - The storefront header fits on phones and tablets when the cart has items.

  - Core's cart button stays on one line ("Cart (2)" no longer wraps into a tall pill), and at 480px and below it shows a cart icon and the count instead of the word. The button keeps its "Cart" label for screen readers. New classes: `dc-cart-trigger__icon`, `dc-cart-trigger__label`, `dc-cart-trigger__count`.
  - Core's currency picker hides its "Empty your cart to change currency." hint visually at 600px and below, where a header row has no room for it. The hint stays in the page for screen readers (the select's `aria-describedby` still points at it), and the select's title carries the same words.
  - The starter header hid the picker's label with a class the picker no longer renders, so "CURRENCY" overlapped the announcement bar on phones. It now hides `dc-currency-switcher__label`, and below 1100px it keeps the hint for screen readers only, so the cart is never pushed off-screen. The menu button and the header actions no longer shrink, and on phones a long shop name ends in an ellipsis instead.

- [#251](https://github.com/emdashCommerce/dashcommerce/pull/251) [`b6a6c7a`](https://github.com/emdashCommerce/dashcommerce/commit/b6a6c7aa2e63a21eab12e6a5fcb34c2c0aed8d57) Thanks [@moset15](https://github.com/moset15)! - The admin order page says why a paid order is on hold: a payment that doesn't match the order total (with both amounts), a payment in another currency, or stock that ran out before the payment arrived, so not all of it was taken. Each recorded reason gets its own line with what to do next; if the provider didn't report the payment's currency or amount, the line leaves that figure out rather than hiding the reason. Orders staff put on hold by hand show no notice, and the notice goes once the order leaves on-hold. The reasons come from a new `holdReasons(order)` helper that reads the flags checkout already stores.

- [#254](https://github.com/emdashCommerce/dashcommerce/pull/254) [`30b1955`](https://github.com/emdashCommerce/dashcommerce/commit/30b19552f34b3960a12e65f2289bc49f38b39159) Thanks [@moset15](https://github.com/moset15)! - A payment for an earlier checkout attempt that arrives after a later attempt from the same cart was already paid now creates an on-hold order instead of a second normal one. The order records `metadata.duplicateOfOrderId`, gets no download links, and its stock is taken as usual so a full refund with Restock items puts the stock back. Checkout drafts now carry `checkoutStartedAt`, core keeps one `cart-paid:<sessionId>` record per cart session that has paid (never removed), and the admin order route returns `duplicateOf` (the first order's id and number) for the hold-reasons notice, which links to that order. Drafts made before this change and counter sales are never flagged. Setting a paid on-hold order to Processing now issues its download links when it has none, so releasing a payment or duplicate hold no longer leaves the shopper without them.

- [#253](https://github.com/emdashCommerce/dashcommerce/pull/253) [`ec9c09b`](https://github.com/emdashCommerce/dashcommerce/commit/ec9c09bacaf9ffdcf850c2b3d02d0df8a890cc76) Thanks [@moset15](https://github.com/moset15)! - Listing cards now show their sold-out badge when a tracked product's live stock runs out, not only when its `stock_status` field says so: "Sold out" on the starter's cards, and the core `ProductCard`'s existing "Out of stock". Live stock is kept by the plugin and nothing updates that field, so a product could sell out and still look available until the shopper opened it.

  - **Cards.** `ProductCard` and the starter's home, shop, category and tag cards render their sold-out badge hidden for tracked products. After the page loads, a small script (`LiveSoldOut`, no React) asks `GET /stock` about them once, 50 ids a request, and reveals the badge for each tracked product with nothing left; a product with variants needs every active variant at 0, and one active variant that doesn't track stock keeps it in stock. `ProductCard` keeps the hidden badge's space, so revealing it doesn't shift the grid. Pages with no tracked products send no request.
  - **Only adds.** A badge set through `stock_status` stays. Untracked products, products that allow backorders, and failed requests leave cards as the field says. The starter's sandboxed edition has no `/stock` route, so its cards don't opt in.
  - **`GET /stock`** adds `untrackedVariants`, the number of active variants that don't track stock, when there are any. `variants` is unchanged, so add-to-cart and the admin Live stock panel read it as before.
  - **Your own cards** can opt in with `stockCardId` and `<LiveSoldOut />` from `@dashcommerce/core/astro`.

- [#252](https://github.com/emdashCommerce/dashcommerce/pull/252) [`4a3dddf`](https://github.com/emdashCommerce/dashcommerce/commit/4a3dddfb5acfb8fa650adb823e5140fe1ae3ee16) Thanks [@moset15](https://github.com/moset15)! - The thank-you page and the admin order page now show the order's breakdown above the total, the same rows as the receipt email: subtotal, the discount and shipping when above zero, and the tax rows (marked as included for tax-inclusive prices). Before, the thank-you page showed only the items and the total, and the admin page only the total, paid and refunded. The public `orders/by-draft` response adds `subtotal`, `discountTotal`, `shippingTotal`, `taxTotal`, `taxLines` and `inclusiveTax`; the email stays masked and no address is added.

## 0.12.0

### Minor Changes

- [#186](https://github.com/emdashCommerce/dashcommerce/pull/186) [`9a4ce58`](https://github.com/emdashCommerce/dashcommerce/commit/9a4ce58ebdcdbeee34e58bdf131687a5e7263c4f) Thanks [@moset15](https://github.com/moset15)! - Shipping zones that name regions now work at hosted checkout. Zones could already list regions within a country (a Nairobi City zone next to a Kenya-wide one), but checkout never asked for one from the zone's list and the admin couldn't enter them, so a region rate rarely applied.

  - **Checkout.** When a zone names regions in the chosen country, `HostedCheckoutForm` shows a required select of those regions by name plus "Elsewhere". In other countries the optional free-text "State or region" box stays, for region tax rates. A new public `cart/shipping-regions` route lists the regions the zones name, by country.
  - **Matching.** Among matching zones with the same `order`, one that names the address's region wins over one that covers the whole country, so a Nairobi zone works next to a Kenya zone on the default order. A lower order still wins first.
  - **Region codes.** Regions are the ISO 3166-2 subdivision part (`30` for Nairobi City, `KE-30`). `cart/shipping-location`, `cart/shipping-address` and `cart/contact` take `KE-30` as `30`, and a county or state name the shop knows ("Nairobi") as its code. In a country whose zones name regions, a region no zone names is kept when it is a real region (Mombasa stays `28`) and otherwise stored as no region; either way it gets the country-wide rate, as "Elsewhere" does, and is never refused. Without a `region` field, `cart/shipping-location` keeps the cart's region if the country is unchanged and drops it if not.
  - **Admin.** The zone editor adds regions to each country of a zone, by name for Kenya's counties and the US states and as codes elsewhere. Editing a zone no longer drops its regions.
  - **Table tax** compares regions the same way on both sides, so a rate saved as "Nairobi", "KE-30" or "30" applies to an address stored as `30`.
  - **Stripe orders** keep the region the cart priced shipping on, not Stripe's free-text state; with no cart region, a state name the shop knows is stored as its code.

  Shops without regional zones see no change.

- [#170](https://github.com/emdashCommerce/dashcommerce/pull/170) [`6b9c19b`](https://github.com/emdashCommerce/dashcommerce/commit/6b9c19b1916eb9c83bd2b57756b6c490904d8ba3) Thanks [@moset15](https://github.com/moset15)! - Counter sales can take payment by "Pay on their phone": the provider's own payment page, shown as a QR code drawn by the page itself, or shared by WhatsApp, SMS, copy or email. Providers opt in with the `link` method and return `paymentUrl`. Vendors' products can now be sold at the counter by the methods a provider lists in `inPersonSplitMethods`, with each vendor's share worked out as for online checkout.

- [#169](https://github.com/emdashCommerce/dashcommerce/pull/169) [`f1989f0`](https://github.com/emdashCommerce/dashcommerce/commit/f1989f09ac49cb788bbcf36caec0059b116b1f64) Thanks [@moset15](https://github.com/moset15)! - Add counter sales: staff sell in person from the shop's products and stock, with the payment taken by a prompt on the customer's phone or a card terminal through the payment provider. Off until an admin turns it on in Settings. Providers opt in with `inPersonMethods`, `listTerminals` and `startInPersonPayment`. The order is created through the same path as an online one, from the webhook or the hosted-return verification, and carries `channel: "in_person"` and the seller. Orders can be filtered by channel.

- [#159](https://github.com/emdashCommerce/dashcommerce/pull/159) [`07821dd`](https://github.com/emdashCommerce/dashcommerce/commit/07821dd6261cf3ec509310e7181472b91a6fd5d7) Thanks [@moset15](https://github.com/moset15)! - Disputes (chargebacks) from any payment provider.

  - New normalised event `dispute.updated` (`providerDisputeId`, `paymentReference`, `status` of `open`, `won` or `lost`, `amount`, `currency`, optional `reason` and `dueAt`). The Stripe adapter maps `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed`; the Paystack adapter maps `charge.dispute.create`, `charge.dispute.remind` and `charge.dispute.resolve`.
  - Core finds the order by payment reference (only when the same provider took the payment) and records the dispute on the order's new optional `disputes` field. Existing orders are unaffected.
  - The first time core sees a dispute, it emails the store's admin users once, with the amount, the deadline (in the shop's time zone when its country has only one, otherwise UTC, with the time left) and where to answer it (the provider's dashboard), and warns not to ship while it's open. If the email fails, the dispute is kept marked `alertPending` and the webhook answers 500, so the provider's retry (or any later event for the dispute) sends it.
  - A lost dispute counts like a refund: a succeeded refund with the reason "Dispute lost", capped at what is still refundable, and the order's totals and statuses are worked out again. The customer gets no refund email; extensions get the usual `order.refunded` event, with the `providerDisputeId`. The order's totals are written first, with the amount counted for the dispute, then the refund row, so a retry after a failure in between adds the row without counting the loss twice. A won dispute leaves the totals alone; a lost dispute that later turns won stops counting.
  - A dispute on a subscription renewal is recorded on the renewal's invoice and alerted, without counting against any order. For Stripe, core asks which invoice the disputed PaymentIntent paid (`/v1/invoice_payments`, or the PaymentIntent's `invoice` on API versions before 2025-03-31); a dispute on a subscription's first payment is recorded on its checkout order, which is stored under the subscription id, including one that arrives before the order is created.
  - A dispute that arrives before its order (Stripe can send `charge.dispute.created` before `checkout.session.completed`) is kept for up to seven days and applied once the order is created.
  - A lost dispute on a payment split with vendors is flagged on the admin order page; vendor shares are not clawed back automatically.
  - The admin order page shows a Disputes card, with "Don't ship until this is resolved" while one is open, and asks for confirmation before marking such an order completed.
  - The payment provider conformance kit accepts `dispute.updated` and checks its shape; Paystack's conformance tests now also run against a dispute webhook.
  - Paystack documents the dispute events but not their payload, so the adapter reads them defensively: an event missing the dispute id, the transaction reference, the amount or a known resolution is left unhandled. Paystack sends no event id, so the event name, dispute id and outcome stand in for one.

- [#168](https://github.com/emdashCommerce/dashcommerce/pull/168) [`9b318c5`](https://github.com/emdashCommerce/dashcommerce/commit/9b318c5e57c9d20f7b5fd69c455eafe2e51d3e48) Thanks [@moset15](https://github.com/moset15)! - Record a hosted order when the shopper returns. For providers other than Stripe, the thank-you page's order poll now checks the payment with the provider (at most every 10 seconds) and records a verified payment the same way the webhook does, so a late or missing webhook no longer leaves the shopper on "Confirming your order…" and the merchant with a payment but no order. Order creation now claims the payment first, so the webhook and the return check never create two orders. A webhook that arrives after the return check still records the provider's split settlement on the order.

- [#187](https://github.com/emdashCommerce/dashcommerce/pull/187) [`c187cc4`](https://github.com/emdashCommerce/dashcommerce/commit/c187cc427bc0fd7c4f99914d7c988ebec02df420) Thanks [@moset15](https://github.com/moset15)! - Local pickup methods can carry a pickup location, opening hours and directions, set on the admin Shipping page. Checkout shows them when the shopper picks pickup and stops asking for a delivery address: name, email and phone are still collected when the payment provider needs them, and Stripe's page is no longer asked to collect a shipping address. The embedded Stripe card form takes a pickup cart's payment with one address, as hosted checkout does. The order, thank-you page, receipt email and admin order page say "Pickup" with the location.

  The text is stored as plain text with length limits (300 / 1000 / 300 characters): control characters are dropped, and angle brackets are kept as typed, since every place that shows the text escapes it. Existing pickup methods keep working unchanged. For providers whose page doesn't collect details, a delivery order now needs a street and town before payment, not just the country.

- [#248](https://github.com/emdashCommerce/dashcommerce/pull/248) [`ee8e80a`](https://github.com/emdashCommerce/dashcommerce/commit/ee8e80a2cd9d8708bc8bd958dd2b44eea280ec3a) Thanks [@cavewebs](https://github.com/cavewebs)! - Add a "Prices include tax" setting for shops whose prices and shipping charges already include tax. With flat or table tax, the tax is taken out of the price instead of added on top: the shopper pays the listed total, and the cart, order and receipt record the tax inside it. Off by default, so existing shops are unchanged.

- [#177](https://github.com/emdashCommerce/dashcommerce/pull/177) [`2c8091d`](https://github.com/emdashCommerce/dashcommerce/commit/2c8091da1cfd5ce6e63460c4e0bde976b4f0a892) Thanks [@moset15](https://github.com/moset15)! - Provider-managed subscriptions can be matched by the provider's own subscription id. A `subscription.updated` event may carry `providerSubscriptionRef` (the provider's id, when it differs from the one core stores) and `providerSubscriptionToken`; core keeps both on the subscription, matches later events that name only the ref, and passes them back to `cancelSubscription` and `resumeSubscription`. An event that arrives before the first payment creates the subscription is kept for a week and applied when it does. Providers can say they cancel at period end (`capabilities.subscriptionCancel: "period_end"`), and the admin then offers only that. The admin and the customer's subscription page offer Resume only when the provider implements `resumeSubscription` (`canResume` on the admin rows and the public subscription). A refused subscription action (`SubscriptionActionRefusedError`) answers 409 with the reason instead of 500, and a cart the provider refuses (`CheckoutRefusedError`) answers `create-session` with a 409 and the provider's message. The token never leaves the server.

- [#189](https://github.com/emdashCommerce/dashcommerce/pull/189) [`efbfb17`](https://github.com/emdashCommerce/dashcommerce/commit/efbfb171d648fcc793ad6d232930cc4d8fb9f4b5) Thanks [@moset15](https://github.com/moset15)! - Refunds now tell "refused" apart from "unconfirmed". When nothing was refunded (over the balance, or a provider refusal such as Paystack's KES 5 minimum), the admin refund route answers 422 `REFUND_REFUSED` and the refund card unlocks with the reason. When the outcome isn't known (a timeout, a provider 5xx), it answers 409 `REFUND_UNCONFIRMED` and holds the order on the server: no other refund for it until "Check refund status" settles that one, even after a reload. If that refund can never be settled, an admin can discard the hold from the refund card (`POST admin/orders/refund-hold/discard`) after checking the provider's dashboard. When the provider's webhook records a refund before the admin's request comes back, a Restock the admin asked for is still applied, once. Core exports `RefundRefusedError` for provider packages. The Stripe adapter tags refunds with `metadata.refundRequestId` and finds an earlier one before creating another, since Stripe forgets idempotency keys after 24 hours. The conformance kit gains an optional `refundRefusal` check, and its provider-errors check now fails a provider that reports a 5xx as refused. Paystack now needs core 0.12.0 or later, because it throws core's `RefundRefusedError`.

- [#235](https://github.com/emdashCommerce/dashcommerce/pull/235) [`7b7254f`](https://github.com/emdashCommerce/dashcommerce/commit/7b7254f03a913527511bd68dfd9e175edd151b07) Thanks [@cavewebs](https://github.com/cavewebs)! - The built-in skins (`calm`, `bold`, `precision`) now ship the v2 designs tested on the marketplace. Stores keep their skin id and colour scheme. What changes: the hero text card grows with long headlines and wraps them instead of overflowing; visible focus rings on buttons, links, inputs and the cart; 44px targets on primary actions, header icons, quantity and coupon controls; tighter marquee and announcement type that stops scrolling under reduced motion; Calm gets 4:5 product photos with a slow zoom, Bold square cards with a hard-shadow hover, Precision dark native controls and spot-lit 4:3 cards. On the starter's hero, the text panel keeps the width the merchant picked (`data-hero-width`).

- [#236](https://github.com/emdashCommerce/dashcommerce/pull/236) [`fc3b165`](https://github.com/emdashCommerce/dashcommerce/commit/fc3b1654bd83b27d38df4e727a3b3b2e8c3958f0) Thanks [@moset15](https://github.com/moset15)! - Subscribers can manage their subscription from a link, whatever the payment provider and whether or not the shop has customer accounts. A new "subscription started" email, the renewal email (now also sent for provider renewals) and the payment-failed email each link to the subscription's own page, and the account page shows a Manage link on each live subscription. An expired link offers to email a fresh one to the address on the subscription. The new emails and page texts are under Storefront text.

- [#184](https://github.com/emdashCommerce/dashcommerce/pull/184) [`66c0be4`](https://github.com/emdashCommerce/dashcommerce/commit/66c0be4b8d3e398e2c46c1336a44d473bba7d702) Thanks [@moset15](https://github.com/moset15)! - Free trials for providers that start them with a card check. A provider declares `capabilities.subscriptionTrials: "card_check"`, `cardCheckAmounts` and `startTrialSubscription`; its checkout charges a small card check and returns `cardCheck`. When the check is paid, core creates the trial order for 0, starts the subscription through the provider as trialing, and refunds the check, which never counts as revenue. Each step is safe to repeat: the webhook asks for redelivery, the thank-you page shows the order, and the cron retries for three days before refunding the check and telling the merchant. A card that can't be charged again (`TrialNotPossibleError`) refunds the check and cancels the order. A running trial stays trialing when the provider reports it active or it is cancelled at period end. The order page shows the check and its refund, the subscriptions page shows the trial's end, the checkout says what the check costs, and the thank-you page's `order.freeTrial` reports it.

- [#190](https://github.com/emdashCommerce/dashcommerce/pull/190) [`6862a8c`](https://github.com/emdashCommerce/dashcommerce/commit/6862a8c765e71b3b776e089e0ca9fcb434a0d984) Thanks [@moset15](https://github.com/moset15)! - Tax table: at the same priority, only the most specific matching rate applies (postcode, then county or region, then country). Before, every matching rate was added, so a Kenya-wide VAT 16% and a Nairobi 10% rate at priority 1 were both charged in Nairobi; now only the Nairobi rate is. Rates at different priorities still add up, so give a rate that should stack (a state and a county levy, say) a different priority. Two rates that are equally specific at the same priority still both apply. Compound rates are unchanged. The Tax page says this above the rates table.

- [#181](https://github.com/emdashCommerce/dashcommerce/pull/181) [`400e35c`](https://github.com/emdashCommerce/dashcommerce/commit/400e35c21826f01d830eaaf330df0e0a02ebc256) Thanks [@moset15](https://github.com/moset15)! - New visitors can start in their own country's currency. Under Settings → Store, a shop with more than one enabled currency can map countries to currencies ("Starting currency by country", saved as `settings:currencyByCountry`, for example `{ "KE": "KES" }`). A new cart starts in the mapped currency for the visitor's country, from Cloudflare's `request.cf.country` or the `CF-IPCountry` header; everyone else starts in the default currency, as before.

  An existing cart never changes currency, and shoppers can still switch while their cart is empty. A mapped currency that is later disabled is ignored. Saving checks each code is a two-letter country and each currency is enabled. Prices are not converted: products still need a price in each enabled currency.

  `shopperCurrency(Astro.cookies, Astro.request)` now returns the starting currency before a visitor has a cart, so listings match the cart. The starter pages and the core product components pass the request. Calls without a request behave as before. Page caches that vary by the `dashcommerce_currency` cookie should also vary by `CF-IPCountry` once countries are mapped.

### Patch Changes

- [#246](https://github.com/emdashCommerce/dashcommerce/pull/246) [`eae36e0`](https://github.com/emdashCommerce/dashcommerce/commit/eae36e0e6e37efb765d49a3a3b6ec54df92ad927) Thanks [@moset15](https://github.com/moset15)! - The embedded (Stripe Elements) checkout asks for the county and area from lists, as hosted checkout does, wherever shipping zones name them. Each choice re-quotes shipping, so the order summary shows the options for that place before the shopper continues. A chosen area is the town, as on hosted checkout. Countries with no named regions keep the free-text box. A returning or signed-in shopper's saved county and area are selected for them. The lists are in a new `@dashcommerce/core/astro/location-picker` module that takes the page's storefront text. The admin's "Ship to" line now names the region ("Nairobi City", not "30").

- [#240](https://github.com/emdashCommerce/dashcommerce/pull/240) [`1963a01`](https://github.com/emdashCommerce/dashcommerce/commit/1963a014958c583c98939ddaf0a69dbd1ef0c93d) Thanks [@moset15](https://github.com/moset15)! - Admins can undo "Cancel at period end" with a new "Keep subscription" button, before the period ends. Stripe always can; another provider can if it implements the new optional `keepSubscription` method (Paystack and Flutterwave can't yet). Cancelling at period end again after keeping now reaches Stripe instead of replaying the first request.

- [#243](https://github.com/emdashCommerce/dashcommerce/pull/243) [`448de9c`](https://github.com/emdashCommerce/dashcommerce/commit/448de9c50febe9493f20f274b578e6566dbe3a00) Thanks [@moset15](https://github.com/moset15)! - Checkout now offers the local pickup methods of every shipping zone that covers the address, after the matched zone's own methods. Pickup set once on a country-wide zone stays on offer where a region zone sets the delivery rate. A pickup whose title the matched zone already offers is not shown twice. Delivery methods of other zones are still not offered.

- [#244](https://github.com/emdashCommerce/dashcommerce/pull/244) [`7d989af`](https://github.com/emdashCommerce/dashcommerce/commit/7d989afd5f0e7ccc9c1f4ca706b10eed51fb531c) Thanks [@moset15](https://github.com/moset15)! - Shipping zones and hosted checkout now name the regions of Nigeria, Ghana, South Africa, Canada, Australia, India, Brazil, the UAE and Japan, as well as Kenya and the US. Region codes follow ISO 3166-2. Zone regions are now compared as codes, so a zone saved with a name ("Lagos") or a full code ("NG-LA") still matches, and the admin saves new ones as codes. Region names match without accents ("Sao Paulo"), and India's replaced codes map to the current ones.

- [#239](https://github.com/emdashCommerce/dashcommerce/pull/239) [`b72a60b`](https://github.com/emdashCommerce/dashcommerce/commit/b72a60bf7cf335731559c2015645fa743a116f10) Thanks [@moset15](https://github.com/moset15)! - The refund card offers "Restock items" only when the refund covers the order's remaining balance. Stock is put back only on a full refund, so on a partial refund the toggle did nothing.

- [#245](https://github.com/emdashCommerce/dashcommerce/pull/245) [`1e72bb4`](https://github.com/emdashCommerce/dashcommerce/commit/1e72bb4c5a48b4b9783b10e46f8824e5c2e5fa1f) Thanks [@moset15](https://github.com/moset15)! - The Shipping page has a "Check an address" card. Enter a country, and optionally a region, area and postcode, to see which zone checkout picks for that address, why (its area, postcode, region or whole country), and the options a shopper there is offered in each currency the shop sells in. It uses checkout's own matching and saves nothing. Rates are for an empty basket: a weight-based rate shows its base price, marked "from", and free shipping with a minimum order is not listed.

- [#249](https://github.com/emdashCommerce/dashcommerce/pull/249) [`2be47f5`](https://github.com/emdashCommerce/dashcommerce/commit/2be47f51104d0ae82550591a1fcaa7d7199f2f9d) Thanks [@moset15](https://github.com/moset15)! - The Shipping page now warns about set-up that leaves shoppers without usable options: a country covered only by zones limited to a county, postcode or area (with a button to add a country-wide zone), a zone with no countries, and two options in one zone with the same name. It no longer calls a zone with no countries an "everywhere" fallback, because checkout never matches one.

- [#250](https://github.com/emdashCommerce/dashcommerce/pull/250) [`b9120c1`](https://github.com/emdashCommerce/dashcommerce/commit/b9120c10f3b2a70f9078ba4c73a61a67435b6b8a) Thanks [@moset15](https://github.com/moset15)! - The Stripe card form now charges the total the shopper sees. It starts without a PaymentIntent and follows the cart, so a delivery option, location or coupon chosen at checkout changes the amount; the intent is made when Pay is pressed. `checkout/create-intent` takes an optional `expectedTotal` and answers 409 `cart_totals_changed` when the re-priced total differs, so the shopper is never charged an amount they didn't see. A shopper now holds stock once: pressing Pay again replaces their earlier hold, and their own hold no longer counts against them. The starter shows the coupon box on the Stripe form again.

- [#237](https://github.com/emdashCommerce/dashcommerce/pull/237) [`44b1f28`](https://github.com/emdashCommerce/dashcommerce/commit/44b1f28ac0db0435ac5a2bd4bf27f285ff41b9d0) Thanks [@moset15](https://github.com/moset15)! - Hosted checkout: the order summary drops the old shipping, tax and total as soon as the shopper saves a new delivery location. Before, it kept them until a new option was chosen, so a location with no rates left a total that no longer applied.

- [#238](https://github.com/emdashCommerce/dashcommerce/pull/238) [`3d576f7`](https://github.com/emdashCommerce/dashcommerce/commit/3d576f7aa4568dd1b070ce49db4499378e47a2ea) Thanks [@moset15](https://github.com/moset15)! - Prices in zero-decimal currencies (UGX, RWF, XAF, XOF, JPY…) and three-decimal ones (KWD, BHD…) now show their real value on the storefront, in the starter's shop pages and product structured data, and in the admin. They used to be divided by 100, so UGX 5,000 showed as UGX 50. The coupon form now saves a fixed amount in the currency's own unit; existing fixed coupons in those currencies now show the amount they were stored with, so check it is the amount you meant.

- [#242](https://github.com/emdashCommerce/dashcommerce/pull/242) [`992dfae`](https://github.com/emdashCommerce/dashcommerce/commit/992dfaeb5da06b73244372d1f9e097e0a2a9a951) Thanks [@moset15](https://github.com/moset15)! - Shipping zones can list delivery areas (towns, districts or estates), so a shop can charge Westlands one rate and the rest of Nairobi another where postcodes aren't used. Areas match the address's town without case, accents or extra spaces, and an area zone wins over a postcode, region or country zone at the same order. Hosted checkout offers the areas in an Area list where zones name them, with "Somewhere else" for the rest, and fills in the town from the chosen area. `cart/shipping-location`, `cart/shipping-address` and `cart/contact` take an optional `area`, stored as the shipping address's city, and `cart/shipping-regions` lists the areas by country and region.

- [#241](https://github.com/emdashCommerce/dashcommerce/pull/241) [`af06936`](https://github.com/emdashCommerce/dashcommerce/commit/af069364e63f77f931a5bc45854e50559dda3976) Thanks [@moset15](https://github.com/moset15)! - Shipping zones can list postcodes, so a shop can charge a city rate next to a country-wide one (Nairobi's 00100–00200 inside Kenya, Lisbon's 1000–1999 inside Portugal). Each country in a zone takes prefixes (`00100`, `SW1`), digit ranges (`1000-1999`) or outward codes (`SW1 `, which leaves out SW10). A postcode zone wins over a region or country zone at the same order; an address without a postcode gets the region or country rate. `cart/shipping-location`, `cart/shipping-address` and `cart/contact` now refuse a ship-to postcode that is longer than 16 characters or holds anything but letters, digits, spaces and hyphens.

## 0.11.0

### Minor Changes

- [#233](https://github.com/emdashCommerce/dashcommerce/pull/233) [`537b145`](https://github.com/emdashCommerce/dashcommerce/commit/537b145f3fa3259d0087ede3c5c5bdcd76bd0225) Thanks [@cavewebs](https://github.com/cavewebs)! - Free checkout. A cart that costs nothing (free downloads, or a coupon that covers everything) now checks out through hosted checkout without a payment provider: the order is created as paid, its downloads are granted, the receipt is emailed, and the shopper goes straight to the thank-you page. The hosted checkout form shows **Get it free** instead of the pay button for such a cart. A free order still needs the shopper's email and address (a shipping address when an item ships), cannot contain a subscription, and free orders are limited to 10 an hour per network, 3 an hour per email address and 1,000 a day per store. Submitting the same cart twice at once places one order. Embedded Stripe checkout (Elements) still refuses a free cart; use hosted checkout for free items. New storefront text keys: `checkout.getFree`, `checkout.freeHint` and `checkout.placingFreeOrder`.

## 0.10.0

### Minor Changes

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`d58979f`](https://github.com/emdashCommerce/dashcommerce/commit/d58979f2736b275cfc11200960e3e387a55f554e) Thanks [@cavewebs](https://github.com/cavewebs)! - Fixes from a walkthrough of the admin on a test store.

  - **New products start as a simple, in-stock product.** The products collection wrote its field defaults under `default`, but EmDash reads `defaultValue`, so every default was dropped. A new product opened with an empty Product Type and Stock Status, and saving failed with "Stock Status is required". `defineProductsCollection()` and the starter seed now use `defaultValue`. Plugins can't change field definitions, and EmDash's field editor has no default setting, so an existing store keeps its empty defaults until each field is updated once through EmDash's schema API (`PUT /_emdash/api/schema/collections/products/fields/<slug>` with `{"defaultValue": …}`, as an Admin): `type` `simple`, `stock_status` `instock`, `backorders` `no`, `manage_stock` `true`, `tax_class` `standard`, `featured`, `is_downloadable` and `is_virtual` `false`, `button_text` `Buy now`.
  - **The price box takes a normal price.** It shows the currency symbol, so typing 24 meant $24 but was stored as $0.24. It now takes 24.99 and stores 2499, using each currency's decimals (JPY has none, KWD has three). Stored prices are unchanged.
  - **Country lists read A to Z by name**, at checkout and in the admin, instead of by ISO code.
  - **A "Live stock" section in the product editor** (EmDash 1.8+). Stock Quantity is the starting count; orders and refunds move a live count kept apart from it, so the editor still showed 20 after one sale left 19. The section shows the live count, and each variant's by SKU. The public `stock` route now includes each variant's `sku`.
  - **The Customers list no longer labels buyers Guest.** Shoppers buy with their email and nothing links a customer to a login, so every buyer showed as Guest. The Account column and its filter are gone, and `admin/customers` ignores the old `guest` parameter.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`36af4d0`](https://github.com/emdashCommerce/dashcommerce/commit/36af4d003573108c641dccd4abee3cff00b04368) Thanks [@cavewebs](https://github.com/cavewebs)! - Buyer accounts. Buyers sign in to the store with a one-time link emailed to them, with no password, and stay signed in on that browser for 30 days. The account page lists their orders with details, downloads, subscriptions and saved addresses, has a profile form, and opens Stripe's billing portal directly. Orders placed before signing up under the same email show up automatically, and checkout fills in a signed-in buyer's email and default address.

  Off by default: turn on "Customer accounts" under Settings → Customer accounts. Sign-in links need an email provider (EmDash → Settings → Email); the settings page warns when none is set.

  The session cookie is `dashcommerce_account` (HttpOnly, SameSite=Lax, Secure on https). The storefront's `/account/verify` page sets it; plugin routes only read it. New pages in the starter: `src/pages/account/verify.astro` and `src/pages/account/sign-out.astro`; `account/index.astro` and `checkout.astro` changed. Sites built from an older starter need those copied over.

  Behind a proxy such as Railway, set `EMDASH_TRUSTED_PROXY_HEADERS` to the header that carries the client IP, so sign-in requests are limited per IP. Without it, links are limited per email (one a minute) and per store (1,000 an hour).

  Also: a Stripe hosted checkout whose email differs in letter case from an existing customer now links to that customer instead of creating a second one.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`10ecfe7`](https://github.com/emdashCommerce/dashcommerce/commit/10ecfe752b9e5070a0cb52fe07b44dbafafe6638) Thanks [@cavewebs](https://github.com/cavewebs)! - Add an integration events outbox and authorised extension routes so a sibling plugin (print-on-demand) can read paid orders, list variants, and mark an order fulfilled with tracking.

  Core writes idempotent `order.paid`, `order.cancelled` and `order.refunded` rows. Extensions authenticate with `X-DashCommerce-Extension-Secret` stored in Settings. EmDash plugins cannot call each other in-process; the HTTP routes are the contract. Existing stores without a secret or tracking fields are unchanged.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`452a643`](https://github.com/emdashCommerce/dashcommerce/commit/452a643255eb7cde7a16874192f7f58e7597d741) Thanks [@cavewebs](https://github.com/cavewebs)! - The Settings page is split into tabs: **General**, **Payments**, **Multi-vendor**, **Reviews**, **Downloads** and **Marketing**. Save all still saves every tab's changes at once. A tab with unsaved changes shows how many, and a tab with a field that needs attention shows a red count, so nothing on a closed tab goes unnoticed. After a save that fails on a closed tab, that tab opens. The "Finish setup" and "Payments aren't set up yet" notices have a **Go to Payments** button. Arrow keys, Home and End move between tabs.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`f15db5d`](https://github.com/emdashCommerce/dashcommerce/commit/f15db5d6667e7fabd53447b8b79cdddfcb3489d6) Thanks [@cavewebs](https://github.com/cavewebs)! - Let a sibling plugin register a live shipping rate provider for the cart items it owns (print-on-demand). Mixed carts add those quotes to the merchant's own rates. Timeouts fall back to the merchant flat rate. Successful quotes are cached per cart hash. Stores with no provider are unchanged.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`0888d78`](https://github.com/emdashCommerce/dashcommerce/commit/0888d780c9e21c34c4caea199dab272421b07264) Thanks [@cavewebs](https://github.com/cavewebs)! - Brand fonts: store admins pick a heading and a body Google Font per skin in Appearance → Customize, with a preview, and the storefront loads them.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`d968e71`](https://github.com/emdashCommerce/dashcommerce/commit/d968e71a79c8b71e9f8fc3aad363d7302b69b5e9) Thanks [@cavewebs](https://github.com/cavewebs)! - Let store admins restyle a skin from Appearance: pick a named colour scheme, or set brand colours per token.

  Skins may declare optional `colors` and `schemes` on `dashcommerce-skin.json` in the v2 sidecar shape (`{ token, label, default }` and `{ id, name, values }`). Scheme id `default` is the skin's own look, so existing stores do not change until a merchant saves a scheme or override. Values are hex, rgb() or hsl() only. `SkinHead` emits a small scoped `html[data-skin]{--token:…}` block after the skin CSS. Built-in Calm, Bold and Precision each ship four schemes.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`de230f7`](https://github.com/emdashCommerce/dashcommerce/commit/de230f70bf07333cccb848c3a36d4ac74d47a441) Thanks [@cavewebs](https://github.com/cavewebs)! - Add a Storefront text admin screen and `t()` helper so merchants can change customer-facing chrome without editing templates. Existing shops keep the English defaults until they save overrides.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`52609d1`](https://github.com/emdashCommerce/dashcommerce/commit/52609d1f855002a650eed70a8ff768e5c5e5e5ad) Thanks [@cavewebs](https://github.com/cavewebs)! - A second webhook secret for Stripe Connect. Stripe sends a vendor's `account.updated` (they finished onboarding and can sell) and `payout.*` (their payout emails) only through a "Connected accounts" destination, which signs with its own `whsec_`. Until now those events failed the signature check, so a vendor became ready only when an Admin pressed Refresh on the Vendors page.

  - New setting `stripeConnectWebhookSecret`, under Settings → Multi-vendor while "Enable multi-vendor marketplace" is ticked. Like the other secrets it is write-only, masked when read back, and only an Admin can change it.
  - `checkout/webhook` tries the main Stripe webhook secret first, then the Connect secret, and accepts the event if either verifies. An event only the Connect secret verifies is acted on only if it is `account.updated` about the connected account it came from or a `payout.*` from a connected account; anything else is answered 200 and ignored, since vendors can cause events on their own accounts. A signature neither secret verifies still gets a 400, and a redelivered event is still recorded once.
  - The Vendors page says whether vendor status updates automatically or needs Refresh after onboarding.

  To set it up, add a destination in Stripe with **Events from: Connected accounts**, the events `account.updated`, `payout.paid`, `payout.failed`, `payout.canceled` and `payout.updated`, and the same webhook URL, then paste its signing secret into the new field.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`c125298`](https://github.com/emdashCommerce/dashcommerce/commit/c125298f74922ed85156294af15d970761090647) Thanks [@cavewebs](https://github.com/cavewebs)! - Add product variant admin CRUD, a public variants list, and a storefront picker so variable products (sizes, colours) can be bought.

  Merchants manage variants under **Variants**. The product page shows option selects, updates price/stock/image for the chosen combination, and sends `variantId` to the cart. Out-of-stock options are disabled. Existing simple products are unchanged.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`839e9d7`](https://github.com/emdashCommerce/dashcommerce/commit/839e9d79cf6ea194f8e476c0fd11c5656e0b01e0) Thanks [@cavewebs](https://github.com/cavewebs)! - Vendors can apply to sell from the storefront. Mount `<VendorApplication />` (from `@dashcommerce/core/astro/components/VendorApplication.astro`) on a "Sell with us" page: it asks for the shop's name, email, the country they'll be paid in, what they sell and a link to their website or social page. Applications appear in a new **Applications** section on the Vendors page, where the operator approves, declines or deletes them. Approving creates the vendor and emails them their settings link, where they set up payouts and shipping. A new **New vendors** setting on the Multi-vendor tab chooses how sellers join: **Approve each application** (the default), **Anyone can sign up** (the settings link is emailed at once) or **Closed**. The form takes applications only on a marketplace, and it is guarded against spam: a hidden field, at most 5 applications an hour from one network and 100 a day for the store, and the same answer whether or not an email is already known.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`5f5f016`](https://github.com/emdashCommerce/dashcommerce/commit/5f5f0168285ee336bf24d284c22beda0f0a6e8b0) Thanks [@cavewebs](https://github.com/cavewebs)! - A coupon now has an owner, and on a marketplace it discounts only its owner's products.

  **Action needed on a marketplace store: your existing coupons stop discounting vendors' products.** Every coupon you have today belongs to the store. After this upgrade a store coupon takes its discount from your own products only, and the cart refuses it ("Coupon does not apply to any item in cart.") when it holds vendors' products only. To keep discounting a vendor's products, create a coupon owned by that vendor: Coupons, New coupon, Owner. A coupon has one owner, so a promotion across several vendors needs one coupon per vendor, each with its own code.

  The rules:

  - A vendor's coupon discounts only that vendor's products. The vendor bears it: it comes off their payout, and your fee on those products falls with it, because your fee is charged on the discounted price.
  - The store's coupon (no owner) discounts only your own products.
  - A coupon never takes money from another seller. A fixed amount larger than its owner's products in the cart stops at those products.
  - A percentage, a fixed amount, and the minimum and maximum spend are all measured against the owner's products in the cart, not the whole cart. A product coupon's included and excluded products work as before, within the owner's products.
  - A vendor's free-shipping coupon takes that vendor's shipping fee to zero and touches nobody else's shipping. The fee stays in the cart and on the order as a zero. Your own free-shipping coupon frees only your shipping method, as before.
  - A cart that has products but none of a coupon's owner's refuses the coupon, and a coupon already on a cart is removed when its owner's last product leaves.
  - A shopper can use coupons from different owners in one cart, each coming off its own seller, unless a coupon is set not to combine with others.
  - Only an Admin can choose a coupon's owner, or edit or delete a coupon a vendor owns; an Editor gets a 403. Editors still create and edit the store's own coupons. Vendors cannot create coupons themselves yet: you create them on a vendor's behalf, and there are no limits for you to set on them.

  How a payment is divided now reads what each coupon took off each product, instead of sharing the cart's whole discount over every product by price. A product coupon no longer reduces what other sellers are paid. If several coupons together take more off one seller than that seller's products cost, a checkout that pays a vendor is refused with a 409 before anything is charged, where the excess used to come off the other sellers.

  A store on Stripe with Connect off has no marketplace. The store's own coupons apply to every eligible product as before, whoever owns the product. A coupon owned by a vendor is refused there, because the store would bear it. A vendor's settings link does not work there either.

  For developers: `Coupon.vendorId` is the owner. An applied coupon on a cart carries `vendorId` (on a marketplace) and `lineDiscounts`, the minor units it takes off each line by line id; they add up to its `discountAmount` and are worked out again from the stored coupon whenever the cart changes and at checkout.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`4cfc44b`](https://github.com/emdashCommerce/dashcommerce/commit/4cfc44b43abf2524c07ddf3ccddb3ca8f0a825d7) Thanks [@cavewebs](https://github.com/cavewebs)! - A vendor now has a payout country, chosen before their payout account is created and checked with the payment provider.

  - Providers can implement `listPayoutCountries(ctx, credentials)` to say which countries the store's account can pay vendors in. Stripe reads its supported countries from Stripe, and Paystack reports the countries of the store's own Paystack account. A provider that does not implement it, or returns `null`, accepts any country as before.
  - Core refuses a Stripe Connect account, a provider payout account or a typed-in account id in a country the provider does not list, and records the country on the vendor as `payoutCountry`. The country cannot change while the vendor has a payout account.
  - Stripe Connect onboarding now needs a country for a new vendor. Sending a fresh link to a vendor who already has a Stripe account is unchanged.
  - Adding a vendor with an existing provider account id, or typing in a new one when editing a vendor, now needs `payoutCountry`. The Vendors page has a Payout country field for both.
  - Vendors onboarded before this keep working. A Stripe vendor's country is filled in from their account the next time it is refreshed, and an existing typed-in account can be saved again without a country.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`88f3cfc`](https://github.com/emdashCommerce/dashcommerce/commit/88f3cfc0609340e812accc7e470f7b2b12702fc1) Thanks [@cavewebs](https://github.com/cavewebs)! - A vendor's products can only be bought while the vendor is ready to sell, and the operator can suspend a vendor.

  - A vendor is ready when they are not suspended and have an active payout account with the store's active payment provider: on Stripe Connect a connected account that can take charges, on a split provider an active payout account with that provider.
  - `cart/items` answers 409 with code `seller_unavailable` for a product whose vendor is not ready. The message does not name the vendor or say why.
  - Checkout asks again for every line, so a vendor suspended after an item went into the cart cannot be paid. The line is reported as `seller unavailable` in the cart validation errors.
  - `PATCH admin/vendors/item` takes `suspended: true | false` (Admin only), and the Edit vendor form has a Selling field for it.
  - `GET admin/vendors` returns `sellBlock` on each vendor: `null`, `suspended`, `no_payout_account` or `missing`.

  A store on Stripe with Connect off is unchanged: it has no marketplace, and the platform sells vendor products itself. A suspended vendor's products are refused there too.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`0c126b4`](https://github.com/emdashCommerce/dashcommerce/commit/0c126b4d4921a285aed68ee2cffcd9003e72a5f4) Thanks [@cavewebs](https://github.com/cavewebs)! - Vendors can now manage their own selling settings through a link you send them, and they are emailed their part of every new order.

  **The settings link.** There is still no vendor login. An Admin sends a vendor a link with `POST /admin/vendors/settings-link` and the vendor's id. The answer carries the link so you can copy it, and the link is emailed to the vendor when the store can send mail. This change is the server side only: the page the link opens (`/vendor/settings`) and the button on the Vendors page come with the next change, so do not send links before you have that page. With the link a vendor can:

  - choose the country they are paid in, from the countries your payment provider pays in, until they have a payout account;
  - on Stripe Connect, start or continue Stripe's payout onboarding. With any other provider you still add the vendor's payout account on the Vendors page;
  - set where they ship and what it costs;
  - create coupons for their own products and switch them off and on. A coupon code can exist once in the store, so a code somebody already uses is refused.

  What a vendor cannot do with it: see or change another vendor, your own coupons, their platform fee, their payout account or any store setting.

  A link works for 7 days and for one vendor. Sending a vendor a new link stops every link you sent them before, so send a new one if a link reaches the wrong person. A suspended vendor's link stops working until you unsuspend them. Treat the link like a password for that vendor's settings: anyone who has it can change them until it expires or you replace it.

  **The new-order email.** When an order is paid, each vendor with products on it gets one email: their own lines, the ship-to name and address when something of theirs ships, and what they are paid (items, discount, shipping, tax, your fee, and the amount paid to them). It never shows the shopper's email or phone, or other sellers' lines and amounts. If the order is on hold for your review, the email tells the vendor not to ship yet. Nothing is sent on a store without a marketplace or for an order of your own products only.

  **Coupons are checked when they are created.** `POST /admin/coupons` now refuses a coupon it could not apply (an unknown discount type, a negative or non-numeric value, a percentage over 100) with a 400 instead of saving it. Coupons created on the Coupons page are unaffected.

  For developers: the vendor routes are public and read the token from the `X-Vendor-Token` header only (`GET /vendor/settings`, `POST /vendor/settings/shipping-rules`, `/coupons`, `/coupon-status`, `/payout-country`, `/onboarding-link`). `GET /admin/vendors` items gain `shipsPhysical` (the vendor has at least one shipping rule) beside `sellBlock`. `Vendor.settingsLinkNonce` is part of what a link signs.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`a304c7d`](https://github.com/emdashCommerce/dashcommerce/commit/a304c7dd571f047f214a205b65e0e0b48228b6dc) Thanks [@cavewebs](https://github.com/cavewebs)! - Vendors now have a settings page, and the Vendors page has the screens to go with it.

  **Add the page to your store.** The settings link you send a vendor opens `/vendor/settings` on your site. A marketplace store needs that page before it sends links. Create `src/pages/vendor/settings.astro` and put this in it, inside your own layout:

  ```astro
  ---
  import VendorSettings from "@dashcommerce/core/astro/components/VendorSettings.astro";
  ---
  <VendorSettings />
  ```

  Keep the path as it is: the link, and the way back from Stripe's payout onboarding, both go to `/vendor/settings`. Keep the page out of search engines and do not load third-party scripts on it.

  **What a vendor sees there.**

  - **Status**: whether they can sell, and what is missing if they cannot. A vendor with no shipping rules is told their physical products cannot be bought until they add where they ship.
  - **Payouts**: they choose the country they are paid in, from the countries your payment provider pays in. On Stripe Connect a "Set up payouts" button then takes them to Stripe's onboarding and brings them back to the page. With any other provider the page tells them the store sets up their payout account, which you still do on the Vendors page.
  - **Shipping**: a list of rules, each with its countries and one fee per order for each of your store's currencies. Fees are typed as amounts (5.00), not minor units. A country can be in one rule only. A currency left empty means they do not ship in it.
  - **Coupons**: their coupons with what each does, its status and how often it was used, a button to switch each off and on, and a form for a new one: a percentage off their items, a fixed amount off their items, or free shipping on their items, with optional start and end dates and a usage limit.

  A link that is wrong, expired or replaced shows one message asking the vendor to get a new link from you, and nothing else.

  **On the Vendors page.**

  - **Settings link**, on each vendor's row, sends that vendor a new link and shows it for you to copy, with when it expires and whether it was emailed. Only an Admin sees the button. Whoever holds the link can manage that vendor's shipping, coupons and payout setup, and sending a new link ends the old one.
  - **Shipping rules** in the Edit vendor window, so you no longer need `PATCH admin/vendors/item` by hand to set them.
  - A **Selling** column says why a vendor is not selling: "Selling", "Suspended" or "No payout account", with "no shipping rules (physical products cannot be bought)" added for a vendor who has none.

  For developers: `VendorSettings.astro` takes no props and wraps `VendorSettingsIsland`. The page reads the token from the URL fragment, keeps it in `sessionStorage` under one key for the tab, removes it from the address bar, and sends it only as the `X-Vendor-Token` header. New storefront class names, for skins: `dc-vendor-settings`, `dc-vendor-settings__section`, `dc-vendor-settings__countries`, `dc-vendor-settings__table`, `dc-vendor-settings__error`, `dc-vendor-settings__ok`.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`d47c566`](https://github.com/emdashCommerce/dashcommerce/commit/d47c566d511467a69e50d89d9d918f4b6ed42015) Thanks [@cavewebs](https://github.com/cavewebs)! - Each vendor now ships their own products and charges their own shipping fee.

  - A vendor has shipping rules: a list of countries and one fee per order for each currency they sell in. A country in no rule is not shipped to. There is no "everywhere" rule.
  - A cart with physical items from a vendor adds that vendor's fee once the shopper's country is known, whatever the quantity. A cart with items from three vendors has three fees. Digital items carry no fee.
  - Your own shipping zones and methods now cover only your own products. The shopper still picks one of your methods when the cart has your products in it; a cart of vendors' items alone needs none. Your weight-based and free-over-an-amount rates are worked out from your own items only.
  - The cart and checkout summaries show one shipping row per vendor, with the vendor's name.
  - If a vendor does not ship to the shopper's country, or has no fee in the cart's currency, checkout is refused with code `vendor_does_not_ship` and the affected `lineIds`, before anything is reserved or charged. The cart lists the same lines as `unshippableLineIds` as soon as a country is set, and `HostedCheckoutForm` names them.
  - `cart/delivery` only offers countries that every vendor in the cart ships to.
  - The fees are worked out again from the vendor's rules at checkout, so a fee changed while an item sat in a cart is the one charged.
  - Orders record each vendor's shipping fee as `vendorShipping`.

  **Action needed on a marketplace store.** A vendor's physical product cannot be added to a cart until the vendor has at least one shipping rule (`cart/items` answers 409 `seller_unavailable`), and one already in a cart is refused at checkout. Add rules for every vendor who sells physical products when you upgrade. There is no screen for this yet: an admin sets them with `PATCH admin/vendors/item`, for example `{ "shippingRules": [{ "countries": ["KE", "UG"], "fee": { "KES": 30000 } }] }`. The list replaces the vendor's rules; `[]` clears them. Country codes are two upper-case letters, a country can be in only one rule, and each fee is a whole number of minor units in one of the store's enabled currencies.

  A coupon of your own that gives free shipping still frees only your own shipping method, not a vendor's fee. Each vendor is paid their own shipping fee; see the entry on how a payment is divided.

  A store on Stripe with Connect off is unchanged: it has no marketplace, and your own shipping covers every product.

  `cart/shipping-methods` now also returns `required`, which is `false` when the cart needs none of your methods.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`87fe80e`](https://github.com/emdashCommerce/dashcommerce/commit/87fe80e54aaf8a1af6c203012c540ec31b2da26d) Thanks [@cavewebs](https://github.com/cavewebs)! - One payment is now divided between you and your vendors the same way on every payment provider. **This changes what vendors are paid on existing marketplace stores. Read the two provider sections before you upgrade.**

  The rule, for each vendor in an order:

  - Your fee is your fee percent of the vendor's items after discounts, rounded to the nearest minor unit. Shipping and tax carry no fee.
  - The vendor is paid their items, less their part of the discounts, plus their shipping fee, plus the tax on their part of the order, less your fee.
  - You keep your fee and nothing else from a vendor's items. Your own products' money stays with you, with no fee and no payout.

  A discount comes off the seller whose coupon it is; see the entry on coupon owners. Tax is shared in proportion to what each seller is taxed on. All amounts are whole minor units and always add up to the amount charged. Which fee percent applies has not changed: the vendor's own if it is above 0, otherwise the store's.

  **Stripe Connect.** A vendor's order is still one destination charge, and the vendor still receives the charge less your application fee. The fee is now worked out on the discounted item price, where it used to be worked out on the full price. With no coupon nothing changes. With a coupon your fee is smaller and the vendor receives more. Example: items 100.00, a 10.00 coupon, 5.00 vendor shipping, 9.00 tax and a 10% fee is a 104.00 charge. Your fee was 10.00 and the vendor received 94.00; your fee is now 9.00 and the vendor receives 95.00. A vendor whose fee is 100% is now refused at checkout, as it already was on other providers.

  **Paystack, Flutterwave and other providers that split one payment.** A vendor's share used to be their full item prices less your fee; you kept all shipping and all tax, and bore every discount. A vendor's share now includes their shipping fee and their tax, and their part of any discount comes off it. The same example: the vendor used to receive 90.00 and you kept 14.00; the vendor now receives 95.00 and you keep 9.00. On a cart of vendors' items only, your fee is all you keep, and the provider's own transaction fee comes out of it. If your fee is smaller than the provider's fee, Paystack refuses the payment (the shopper sees `split_not_possible`) and Flutterwave does not split it and settles the whole payment to your main account. Check that your fee percent covers your provider's fee before upgrading. A coupon larger than your share of an order used to be refused at checkout; it is now accepted, because it comes off the vendors' shares.

  With Stripe Tax, core does not know the tax until Stripe has taken the payment. The vendor on a Stripe Connect order still receives it, because they receive the charge less your fee. The order records that tax as zero in its per-seller table.

  Vendors' tax is now paid to them. Whether a vendor or you must report that tax depends on your marketplace's tax position; this release only changes where the money goes.

  Also in this release:

  - Orders with a vendor's items record the per-seller table as `sellerSplits`: for each seller the items, discount, shipping, tax, fee percent, fee, the amount paid to the vendor and the vendor's payout account. The admin order detail API returns it. There is no screen for it yet. `Order.vendorSplits` was never written and is deprecated.
  - One seller per cart where the provider needs it. Stripe Connect pays one vendor per payment, so on a Stripe Connect store `cart/items` now answers 409 `one_seller_per_cart` when a shopper adds an item from a different seller than the items already in their cart (another vendor, or your own products next to a vendor's). The cart is left as it was. `AddToCartIsland` shows the message and a "Start a new cart" button that empties the cart and adds the item. A cart that already holds several sellers is still refused at checkout, now with the same code and a clearer message. Stores on Paystack, Flutterwave or another provider that splits one payment keep taking carts from several sellers, and a Stripe store with Connect off is unchanged.
  - Provider authors: `capabilities.multiSellerCheckout` says whether one checkout can pay several sellers. Missing means the same as `capabilities.splits`.
  - If a cart's amounts cannot be divided exactly between its sellers, checkout is refused with a 409 before anything is charged.

### Patch Changes

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`7a40b98`](https://github.com/emdashCommerce/dashcommerce/commit/7a40b98ce672418979a75990cd443c9888eaed65) Thanks [@cavewebs](https://github.com/cavewebs)! - Admin pages that stacked many sections now use tabs: **Vendors** (Vendors, Applications, Add a vendor), **Reports** (Revenue, Subscriptions, Top products, Top customers) and **Customize skin** (Schemes, Brand colours, Fonts). Settings, Appearance and Storefront text share the same tab bar, with arrow-key movement. Storefront text saves and discards one tab at a time and uses the full page width. Dropdowns draw their chevron clear of the border.

  EmDash 0.37 support is restored: the vendor-application limit and the download signing secret no longer call KV methods 0.37 lacks, and the sign-in pages use the configured site URL behind a proxy on EmDash before 1.8. The Lite plugin no longer bundles vendor code it does not use.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`4a5646c`](https://github.com/emdashCommerce/dashcommerce/commit/4a5646c1a4d8942b66e6e0a9c81be9d7a04eba73) Thanks [@cavewebs](https://github.com/cavewebs)! - Refunds on Stripe Connect vendor orders now come out of the vendor's balance. A vendor order is a destination charge, so the vendor holds the money and the platform holds its fee. The refund now reverses that transfer and returns the platform fee in the same proportion, so a full refund leaves both sides where they started. Before this, Stripe took the whole refund from the platform's balance and the vendor kept their share.

  Core asks Stripe whether the payment went to a vendor, so this also applies to orders placed before the upgrade. Orders without a vendor are refunded as before.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`d62c3dc`](https://github.com/emdashCommerce/dashcommerce/commit/d62c3dcf3cddd2b199470b90f8d9d7b63924703e) Thanks [@cavewebs](https://github.com/cavewebs)! - "Test Stripe connection" checks the secret key typed on the Settings page before it is saved, instead of reporting "not set".

## 0.9.1

### Patch Changes

- [#209](https://github.com/emdashCommerce/dashcommerce/pull/209) [`ec3dfbb`](https://github.com/emdashCommerce/dashcommerce/commit/ec3dfbb0a0e1d39285663a3eafc73f9b27a28d06) Thanks [@cavewebs](https://github.com/cavewebs)! - Tighten checkout and billing-portal handling.

  - Hosted checkout renders shipping method titles, delivery estimates and prices as plain text.
  - `checkout/create-intent` (Stripe Elements) now requires a delivery option for a cart with physical goods, as `create-session` already does. It answers 409 `shipping_selection_required` until one is chosen, and the form retries once it is. A store that ships physical goods through embedded checkout needs at least one shipping method for each zone it sells to.
  - `checkout/create-intent` answers 409 `stripe_tax_requires_hosted_checkout` when the tax mode is Stripe Tax, because a PaymentIntent has no automatic tax. Use hosted checkout with Stripe Tax, or the flat or table tax mode with embedded checkout.
  - The billing-portal routes keep a `returnUrl` only when it is on the store's own site, and use `/account` otherwise.

## 0.9.0

### Minor Changes

- [#146](https://github.com/emdashCommerce/dashcommerce/pull/146) [`9700a5a`](https://github.com/emdashCommerce/dashcommerce/commit/9700a5a4677d54a5127469cb092cd66fd14e2789) Thanks [@alexasomba](https://github.com/alexasomba)! - Require an available delivery rate after hosted checkout reprices the cart. A physical product bundled with a file still requires delivery and keeps its download grant; grant issuance no longer depends on `isDigital`.

  Existing shops: downloadable products with Virtual turned off now require a delivery option. Turn Virtual on for download-only products that should not ship.

  Expose cart delivery destinations for checkout forms using the current currency, available methods, and configured region precedence.

- [#142](https://github.com/emdashCommerce/dashcommerce/pull/142) [`01c0e2e`](https://github.com/emdashCommerce/dashcommerce/commit/01c0e2e7406bd09f93f4566001802542dbc533bc) Thanks [@alexasomba](https://github.com/alexasomba)! - Let trusted native checkout integrations report tax already included in a server quote, keep that mode across storefront calls, and preserve the charged total. Ordinary carts continue using the store's tax policy, and request bodies cannot enable the override.

- [#147](https://github.com/emdashCommerce/dashcommerce/pull/147) [`3bbe9ab`](https://github.com/emdashCommerce/dashcommerce/commit/3bbe9ab2aad94f17bbecdb75ce9b905825dc713a) Thanks [@alexasomba](https://github.com/alexasomba)! - Record Stripe renewal invoice refunds separately from ordinary order refunds. A private admin route exposes the current refund history and confirmed total for a linked invoice.

### Patch Changes

- [#196](https://github.com/emdashCommerce/dashcommerce/pull/196) [`cfa2620`](https://github.com/emdashCommerce/dashcommerce/commit/cfa2620a810609938860fcee11f3dd266c04522c) Thanks [@alexasomba](https://github.com/alexasomba)! - Support EmDash 1.8.0 with a version-specific host patch and an updated compatibility range.

## 0.8.0

### Minor Changes

- [#194](https://github.com/emdashCommerce/dashcommerce/pull/194) [`fcea0bd`](https://github.com/emdashCommerce/dashcommerce/commit/fcea0bd4ef8e968c4b588b7b414e57720336b096) Thanks [@cavewebs](https://github.com/cavewebs)! - Skin loader (v1). A skin restyles the storefront at runtime, with no rebuild (docs/specs/templates-and-skins.md §4).

  - Three built-in skins ship with core: Calm shelf (`calm`), Bold blocks (`bold`) and Dark precision (`precision`).
  - New **Appearance** admin page: activate a skin or go back to the template's default look, preview a skin in a new tab, upload a skin (a `.zip`, or its `dashcommerce-skin.json` and CSS file), delete uploaded skins, and let any visitor preview skins with `?skin=<id>` (for demo stores).
  - Uploads are checked with the same rules as `docs/specs/tools/check-skin.mjs` (scoped selectors, required tokens, 40 KB limit, no `@import`/`url()`/`</style>`, no hiding core components or the merchant's hero media), then parsed and re-serialised with postcss. Only the re-serialised CSS is stored, and it is served from `skins/css` as `text/css` with `X-Content-Type-Options: nosniff`, never inlined into the page.
  - New settings `storefrontSkin` and `allowSkinPreview` (admin-only), and a `skins` storage collection.
  - `@dashcommerce/core/astro` exports `getActiveSkin(Astro)`, `SkinHead`, `withoutSkinParam` and `hasSkinPreviewParam` for layouts. Signed-in admins can always preview with `?skin=<id>`; the choice is kept in a `dc_skin` cookie and `?skin=default` clears it.
  - `postcss` and `fflate` are new dependencies (both run on Cloudflare Workers and Node).

### Patch Changes

- [#188](https://github.com/emdashCommerce/dashcommerce/pull/188) [`519bd2e`](https://github.com/emdashCommerce/dashcommerce/commit/519bd2eebe292449db6229d365db46c7f7b43de8) Thanks [@moset15](https://github.com/moset15)! - Checkout fields fit narrow phones. The hosted checkout's two-field rows (country and postcode, first and last name) kept the inputs' default width, which pushed the form to about 412px and made a 360px screen scroll sideways. Inputs and selects now fill their column and can shrink below that width. The starter's on-page checkout gets the same rule.

## 0.7.0

### Minor Changes

- [#151](https://github.com/emdashCommerce/dashcommerce/pull/151) [`21a5ee9`](https://github.com/emdashCommerce/dashcommerce/commit/21a5ee98bef9d7c24f4bc39888279201c8ea9c94) Thanks [@cavewebs](https://github.com/cavewebs)! - Live stock now lives in a `stock_levels` plugin collection, with a public `GET /stock` lookup and an admin `POST /admin/stock/set` action to restock to any quantity.

  Paid orders no longer write `stock_quantity` on the product. Plugin `content.update` on EmDash 1.6 stages a draft and leaves the published row unchanged, so those writes never moved what checkout reads.

  The product's published `stock_quantity` (and a variant's `stockQuantity`) is the merchant-set baseline. Publishing a different number resets live on-hand. Publishing the same number is a no-op in EmDash, so restocking back to the baseline (sold 3 of 10, restock to 10) uses `POST /admin/stock/set`.

  Existing shops on EmDash 1.6+: sales that ran on 0.5.0 only staged drafts. Live published stock is still the original number. Recount from orders, then either publish a new quantity or call the admin set-stock action. Discard any leftover stock-only drafts so publishing them does not reset the count.

  A full refund with Restock puts the order's units back. A partial refund without line quantities leaves stock alone. A paid order after a sell-out stays on hold (including when payment already mismatched) until stock is replenished.

### Patch Changes

- [#174](https://github.com/emdashCommerce/dashcommerce/pull/174) [`be4c4ab`](https://github.com/emdashCommerce/dashcommerce/commit/be4c4ab6f425c0fe972c657e5139db1e45ac104e) Thanks [@cavewebs](https://github.com/cavewebs)! - Storefront islands show a readable string when an API answers `{ error: { code, message } }` (for example EmDash 1.7 `STORAGE_INDEXES_NOT_READY`) instead of crashing with React error [#31](https://github.com/emdashCommerce/dashcommerce/issues/31).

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

- [#176](https://github.com/emdashCommerce/dashcommerce/pull/176) [`0359ffb`](https://github.com/emdashCommerce/dashcommerce/commit/0359ffb53fc50bfda3c950d6a8e08d7eb0bcf519) Thanks [@cavewebs](https://github.com/cavewebs)! - Fix Postgres jsonb plugin-storage reads that crashed with `JSON.parse("[object Object]")`, and replace checkout country text fields with ISO country dropdowns.

- [#171](https://github.com/emdashCommerce/dashcommerce/pull/171) [`66e5aff`](https://github.com/emdashCommerce/dashcommerce/commit/66e5aff0253f053a27a8e0a0cb686647b765dd37) Thanks [@cavewebs](https://github.com/cavewebs)! - Ship `intervalLabel` with the storefront source so `SubscriptionPortalIsland` resolves when `@dashcommerce/core` is installed from npm.

## 0.6.0

### Minor Changes

- [#133](https://github.com/emdashCommerce/dashcommerce/pull/133) [`88e28ba`](https://github.com/emdashCommerce/dashcommerce/commit/88e28baa5647007160ea53d753eda012a88413bb) Thanks [@moset15](https://github.com/moset15)! - Add the coupon box to the checkout order summary. Until now a code could only be entered on `/cart`, so a shopper who went from the cart drawer straight to checkout never saw one. The cart page and `CheckoutSidebarIsland` now share one `CouponBox` island, which uses the existing `cart/coupon` and `cart/coupon/remove` routes; applying or removing a code refreshes the summary totals. The cart drawer is unchanged.

  `CheckoutSidebar` takes a `couponEntry` prop (default `true`). The starter turns it off when its embedded Stripe Elements form is on the page: that form sets up the payment before the customer presses Pay, so a code applied afterwards would show as a discount without being charged. Hosted and on-page checkouts through `HostedCheckoutForm` (Stripe Checkout, Paystack and other providers) fix the amount when Pay is pressed and keep the box.

- [#107](https://github.com/emdashCommerce/dashcommerce/pull/107) [`f8a15c8`](https://github.com/emdashCommerce/dashcommerce/commit/f8a15c8fcd7359f51cf93fc033f5f580c2ad1bc0) Thanks [@alexasomba](https://github.com/alexasomba)! - New package: a Flutterwave payment provider for DashCommerce, built on core's PaymentProvider interface.

  - Hosted checkout and on-page Flutterwave Inline (card, M-Pesa, mobile money) in NGN, USD, GBP, EUR, KES, GHS, ZAR, UGX, TZS, RWF, XOF, XAF, ZMW, MWK and EGP.
  - Amounts convert at the boundary using the currency's minor-unit factor, now available in Core's payment-provider entry point. UGX, RWF, XOF and XAF use whole units in both systems.
  - Orders only from a signed `charge.completed`, confirmed with a live verify. `verif-hash` is checked in constant time against the secret hash; repeat and overlapping deliveries are deduplicated.
  - Refunds by transaction id or `tx_ref`, with a durable reservation before submission. A retry can recover the original result without sending another refund. Acceptance stays pending until Flutterwave confirms disbursement or failure.
  - Split payments: core's exact per-vendor allocations map to `subaccounts` with `flat_subaccount`, for hosted and Inline. The subaccount default may be percentage or flat; the transaction override keeps the shares exact.
  - In-admin vendor onboarding: list banks or mobile-money channels, verify the account name, create the collection subaccount, and store the masked result. Re-adding the same bank account returns the existing subaccount instead of failing.
  - Cart discounts: `capabilities.coupons` is true; the discount is applied to the amount Flutterwave charges.
  - Subscriptions through Flutterwave Payment Plans: one plan per checkout (the plan id is the subscription key), `payment_plan` on hosted and Inline, verified renewal invoices matched to the plan, amount and currency, and cancel/resume through the plan. Late renewals do not reactivate cancelled subscriptions. Card-only; no trials, pause or in-place upgrades.
  - Split reconciliation: parses `meta.split_settlement_info` and `app_fee` into core's `splitSettlement`, so the order records what each subaccount earned.
  - "Test Flutterwave connection" checks the saved key in test or live mode with a read-only balances call.

  Install alongside the Core 0.6 release that includes the payout onboarding, split settlement, subscription and currency conversion changes used by this provider. Register with `import "@dashcommerce/flutterwave"`, add `api.flutterwave.com` to `allowedHosts`, and point the webhook at `…/checkout/webhook?provider=flutterwave`.

- [#126](https://github.com/emdashCommerce/dashcommerce/pull/126) [`64e4e22`](https://github.com/emdashCommerce/dashcommerce/commit/64e4e2253365d3a715d83b36bb51e9df365f1608) Thanks [@alexasomba](https://github.com/alexasomba)! - Expose a server-side hosted payment verifier from `@dashcommerce/core/payment-provider`. Apps can check provider status on the checkout return, confirm the saved reference, amount and currency, and pass verified payment evidence to their existing settlement flow while webhooks remain available.

- [#122](https://github.com/emdashCommerce/dashcommerce/pull/122) [`b6a0abd`](https://github.com/emdashCommerce/dashcommerce/commit/b6a0abdfe5cbd259a0b642dcfe851288b411fc0f) Thanks [@alexasomba](https://github.com/alexasomba)! - Allow hosted checkout forms to offer configured payment providers. Explicit provider selections must be registered and have both a secret key and webhook secret configured. Checkout binds the selected provider to the draft and returns a buyer-readable conflict if the selection is unavailable.

- [#153](https://github.com/emdashCommerce/dashcommerce/pull/153) [`15d6c94`](https://github.com/emdashCommerce/dashcommerce/commit/15d6c94f0d5367e122e239c662e7c8b1ba9377ca) Thanks [@moset15](https://github.com/moset15)! - Vendor payout accounts in countries where the provider's API can't look up account names.

  - `PaymentProvider` gains optional `payoutVerificationCountries` (ISO-2 codes): the countries where `resolvePayoutAccount` can confirm an account name. In any other country the Vendors page doesn't ask for a look-up, tells the admin to check the number with the vendor, and saves the account as unverified. Providers that don't set it behave as before.
  - Paystack sets it to Nigeria and Ghana, the only countries its `/bank/resolve` API covers, so a Kenyan or South African shop can set up a vendor's bank or M-PESA account from the form.

- [#107](https://github.com/emdashCommerce/dashcommerce/pull/107) [`cbdf79b`](https://github.com/emdashCommerce/dashcommerce/commit/cbdf79b333fc0e06081b84474ac9a4edbabe7679) Thanks [@alexasomba](https://github.com/alexasomba)! - Provider-managed payout onboarding and richer vendor payout accounts.

  - `VendorPaymentAccount` gains `accountName`, `verified`, `bankName`, `bankCode`, `country`, `maskedAccountNumber`, `metadata` and `createdAt`. `verified: false` means the provider created a usable account it has not verified; core still accepts it for splits.
  - `PaymentProvider` gains optional `listPayoutBanks`, `resolvePayoutAccount` and `createPayoutAccount`, so a provider can onboard a vendor's payout account without sending the merchant to its dashboard.
  - `admin/vendors/payout-banks`, `admin/vendors/payout-account/resolve` and `admin/vendors/payout-account` expose that to the Vendors page, which renders a country/bank/account form for providers that implement it.
  - Verification is optional. The form only requires it when the provider implements `resolvePayoutAccount`; otherwise the account is stored unverified. The country starts from the store's default currency, and `listPayoutBanks` may return mobile-money channels (e.g. M-PESA) as well as banks.
  - A verification result applies only to the provider, country, bank and account number that were selected when verification started.
  - The stored account keeps the resolved account name, bank and a masked account number; the full number is never persisted. Removing it detaches it from the vendor locally; the account at the provider is unchanged.

- [#115](https://github.com/emdashCommerce/dashcommerce/pull/115) [`cf018d0`](https://github.com/emdashCommerce/dashcommerce/commit/cf018d0bd5b28bb6db5390b34ba0aaa8d04413b3) Thanks [@alexasomba](https://github.com/alexasomba)! - Harden refund idempotency with a local ledger.

  - `admin/orders/refund` accepts a `refundRequestId`. The admin UI locks the original details and reuses that ID while the outcome is unknown or pending.
  - `refundOrder` returns the recorded refund to the same order for a repeated request ID, including when the original refund exhausted the balance.
  - The admin refund panel now says "the payment provider" rather than "Stripe", and shows a failed provider refund as an error instead of a success.

- [#107](https://github.com/emdashCommerce/dashcommerce/pull/107) [`e6095c1`](https://github.com/emdashCommerce/dashcommerce/commit/e6095c10bfd752b956a0663b39edcb34dea5f034) Thanks [@alexasomba](https://github.com/alexasomba)! - Make split refunds explicit.

  - `PaymentProviderCapabilities.splitRefunds` lets a provider declare that its API cannot refund a split charge. Missing means yes, preserving Stripe Connect behaviour.
  - `refundOrder` refuses a split order before calling a provider that declares `splitRefunds: false`, with a message pointing to the provider's dashboard.
  - The order records whether checkout sent split allocations, even when the provider webhook carries no settlement details.
  - The order detail's **Split settlement** card warns that a refund comes from the platform balance and that vendor shares are not recovered automatically.

- [#107](https://github.com/emdashCommerce/dashcommerce/pull/107) [`bf57f8a`](https://github.com/emdashCommerce/dashcommerce/commit/bf57f8a4f6924ed4fee80538c005b4934f0d7c0f) Thanks [@alexasomba](https://github.com/alexasomba)! - Record provider-reported split settlements on the order.

  - `NormalizedPaymentEvent` `charge.succeeded` gains `splitSettlement`: per-account minor amounts, the platform remainder and the provider fee, when the provider reports them.
  - `Order.providerSplits` stores it with the account reference mapped to a vendor when core can resolve it, for reconciliation. It never changes the vendor shares core computed.
  - The webhook records it after the order is written. A failure is logged and does not make the webhook retry, because the order is already complete.
  - The admin order detail shows a "Split settlement" card when the order has one.

- [#107](https://github.com/emdashCommerce/dashcommerce/pull/107) [`e92f5f7`](https://github.com/emdashCommerce/dashcommerce/commit/e92f5f7120d1e52d92c9cb730e05c1046a773b63) Thanks [@alexasomba](https://github.com/alexasomba)! - Add a provider-neutral subscription seam.

  - `PaymentProvider` gains optional `getSubscription`, `cancelSubscription` and `resumeSubscription`. Stripe keeps its existing Billing path; providers that manage billing themselves can use these.
  - `charge.succeeded` and `PaymentStatusResult` can carry `ProviderSubscriptionInfo`, so a provider can identify the subscription/plan behind a charge.
  - A normalised `subscription.updated` event lets a provider report a cancellation or status change outside a charge; core updates the local row.
  - New `subscriptions/provider.ts` stores a provider-managed subscription and its invoices in the existing collections. The provider id is part of the unique storage key for both subscriptions and invoices (`${providerId}:${id}`), so two providers cannot collide on a numeric plan or transaction id. The first charge creates an order and a local subscription; later charges are recorded as invoices and extend the period, not as new orders.
  - A charge webhook can retry an incomplete subscription link or billing period update. A paid invoice stores its target period so a retry completes the same renewal.
  - `subscriptions/lifecycle.ts` dispatches cancel/resume to a provider-managed subscription. Pause and in-place plan changes are refused for providers that do not support them. The admin and customer portal hide pause and the Stripe billing portal for those subscriptions.
  - Stripe's `stripeSubscriptionId`/`stripeInvoiceId` fields keep their names for compatibility; they now hold the provider's subscription/plan and invoice id.

- [#135](https://github.com/emdashCommerce/dashcommerce/pull/135) [`88edc95`](https://github.com/emdashCommerce/dashcommerce/commit/88edc95ddb46eff3b194d2f12618621a202efb23) Thanks [@moset15](https://github.com/moset15)! - Start checkout on the shop's own country. Checkout's country field always started on `US`. A new optional `storeCountry` setting (Settings → Store → Shop country, an ISO 3166-1 alpha-2 code) says where the shop is based, and `HostedCheckoutForm` takes a matching `defaultCountry` prop for the ship-to country and a digital order's country. The starter passes the setting to the hosted form and to its embedded Stripe form. Customers can still change the country. Without the setting nothing changes: the ship-to country starts on `US` and a digital order's country starts empty.

- [#152](https://github.com/emdashCommerce/dashcommerce/pull/152) [`4237ddd`](https://github.com/emdashCommerce/dashcommerce/commit/4237ddd7fafcba1738cd788e24d6477dced30f03) Thanks [@moset15](https://github.com/moset15)! - A provider can refuse a vendor split with a `SplitNotPossibleError` (or any error with `code: "split_not_possible"`), for example when the vendors' shares leave the shop nothing to pay the provider's fee from. `checkout/create-session` then answers 409 with a message the shopper can act on and logs the reason, instead of a 500.

- [#154](https://github.com/emdashCommerce/dashcommerce/pull/154) [`35c76c6`](https://github.com/emdashCommerce/dashcommerce/commit/35c76c628039e3f6b80ecebfcf653b4c1f2727c4) Thanks [@moset15](https://github.com/moset15)! - Storefront prices follow the shopper's currency. Before, a shopper who switched to KES saw KES in the cart but USD on the home, shop, category, tag and product pages, and a first visit showed each product's first listed price (often USD) while the currency picker said KES.

  - Cart responses set a `dashcommerce_currency` cookie with the cart's currency.
  - New `shopperCurrency(Astro.cookies)` in `@dashcommerce/core/astro` returns the cart's currency, or the shop's default currency (the one a new cart starts in) before there is a cart. `storefrontCurrency(Astro.cookies)` reads the cookie alone; a malformed cookie counts as unset.
  - The starter's pages pass it to core's product components and their own price labels. `<ProductGrid>`, `<ProductDetails>` and the product grid and embed blocks use it when no `currency` prop is passed; `<ProductCard>` follows the cart cookie. A product with no price in that currency shows "Not available in KES" (core's existing message) or no price on cards.
  - The product page's JSON-LD offer uses the same currency and amount the page shows, so search engines see the visible price.
  - Pages that read it vary by that cookie: a site that turns on page caching must cache per currency.

- [#139](https://github.com/emdashCommerce/dashcommerce/pull/139) [`6deb777`](https://github.com/emdashCommerce/dashcommerce/commit/6deb777c547cefbd998f9a1c1b0c4f40e88141a8) Thanks [@moset15](https://github.com/moset15)! - Charge Stripe subscription renewals the right amount, and show it.

  - Every period now charges the items at full price, their tax and the chosen shipping. With flat or table tax, the tax line recurs with the subscription; before, it was a one-time line, so renewals were charged without tax.
  - A coupon on a subscription discounts the first payment only. A one-time Stripe coupon takes the first invoice down to the cart total; before, subscription checkouts ignored the coupon, so the first charge didn't match the cart.
  - Providers get the renewal amount as `InitCheckoutInput.renewalAmount`, so a provider that bills from a plan can create the plan for it.
  - Each subscription records `renewalAmount`: for Stripe, the sum of its recurring items; for provider-managed subscriptions, the provider's plan amount, or the first payment when the provider doesn't report one. The admin subscription list, past-due widget, customer page and customer portal show it instead of the product price alone; older rows fall back to price × quantity until their next update.

- [#134](https://github.com/emdashCommerce/dashcommerce/pull/134) [`bd7146d`](https://github.com/emdashCommerce/dashcommerce/commit/bd7146dbe5486f7283c6d673f28b578f8c3e1a9e) Thanks [@moset15](https://github.com/moset15)! - Name tax rows by their rate. The cart page, the checkout summary and the order receipt showed a single "Tax" row, so a rate's own name ("VAT") never reached the customer. They now show one row per tax line, labelled with the rate, for example "VAT 16%". The flat rate's tax line is now labelled "Tax" instead of the US term "Sales tax", so it shows as "Tax 16%". A total with no tax lines (an older cart or order) still shows as one "Tax" row, and zero tax shows no row.

### Patch Changes

- [#144](https://github.com/emdashCommerce/dashcommerce/pull/144) [`3bed333`](https://github.com/emdashCommerce/dashcommerce/commit/3bed333607ab2847c9a7d28f07783d569c80e11f) Thanks [@alexasomba](https://github.com/alexasomba)! - Claim an abandoned cart reminder before contacting the email provider. Concurrent scans and uncertain delivery responses cannot send a second reminder for the same cart, and scans no longer overwrite newer cart changes.

- [#158](https://github.com/emdashCommerce/dashcommerce/pull/158) [`3920a8e`](https://github.com/emdashCommerce/dashcommerce/commit/3920a8e5826be169c8b1530f18101372925bb460) Thanks [@moset15](https://github.com/moset15)! - Failed admin actions now show the server's reason (for example why the payment provider refused a refund, or why a list couldn't load) instead of "Request failed with 400".

- [#156](https://github.com/emdashCommerce/dashcommerce/pull/156) [`d9e24c7`](https://github.com/emdashCommerce/dashcommerce/commit/d9e24c79e5a4a84c2d25ef8f27a63e07362b5742) Thanks [@moset15](https://github.com/moset15)! - Admin: the orders, customers and reviews lists no longer show "No orders yet" (and the like) under a load error. The product editor's price boxes no longer squeeze to a few pixels in a narrow column.

- [#155](https://github.com/emdashCommerce/dashcommerce/pull/155) [`3b1e34f`](https://github.com/emdashCommerce/dashcommerce/commit/3b1e34f73beae85ab6b2cb263a0b1bf46d4a6b6b) Thanks [@moset15](https://github.com/moset15)! - Keep money for EmDash Admins. The refund route, payment-setting changes (provider choice, checkout mode, Stripe keys, provider keys and webhook secrets), the payment connection checks, subscription cancel and resume, and vendor payout changes (creating or editing a vendor, onboarding links, payout accounts) now check `ctx.user.role` and answer 403 with a plain message for anyone else, including calls with no signed-in user. EmDash's default `plugins:manage` permission already limits DashCommerce's admin routes to Admins; this keeps money admin-only if other routes are opened to Editors. The admin hides the refund form and greys out the payment cards for non-admins.

- [#115](https://github.com/emdashCommerce/dashcommerce/pull/115) [`8ef87f8`](https://github.com/emdashCommerce/dashcommerce/commit/8ef87f82153e7ec29d3b733a57ea025761f20397) Thanks [@alexasomba](https://github.com/alexasomba)! - Require POST to create checkout sessions and verify that payment events match the checkout draft's provider and reference before settling the order or releasing its stock lock.

  Provider adapters should return the checkout reference on their normalized webhook events. They can also return it in `getPaymentStatus` so Core can compare the reference reported by the provider's verification API with the draft.

- [#94](https://github.com/emdashCommerce/dashcommerce/pull/94) [`fdb2c45`](https://github.com/emdashCommerce/dashcommerce/commit/fdb2c457c39f70cc165aa18e618125a8f184c0cd) Thanks [@moset15](https://github.com/moset15)! - When the payment provider refuses the cart's currency, checkout now tells the customer: "This shop can't take payments in USD right now. Choose another currency, or contact the shop." Before, `create-session` answered 500 and the customer saw "Payment couldn't start. Please try again in a moment", which retrying never fixed.

  Providers signal it by throwing `CurrencyNotSupportedError` (exported from `@dashcommerce/core/payment-provider`) from `initCheckout`. Paystack does this for a currency it doesn't support and for its `unsupported_currency` refusal (an account not enabled for that currency).

- [#127](https://github.com/emdashCommerce/dashcommerce/pull/127) [`394ffb2`](https://github.com/emdashCommerce/dashcommerce/commit/394ffb2899036e02c480fa0e1c29125d124f131a) Thanks [@moset15](https://github.com/moset15)! - Index customers by their Stripe customer id. EmDash refuses a query on a field the collection doesn't index, and `customer.subscription.*` webhooks find the customer by `stripeCustomerId`, so every paid Stripe subscription answered 500 "Cannot query on non-indexed field 'stripeCustomerId'" and was never recorded.

  The route test harness now refuses `where`, `orderBy` and `count` on fields a collection doesn't index, as EmDash does.

- [#148](https://github.com/emdashCommerce/dashcommerce/pull/148) [`b2985f3`](https://github.com/emdashCommerce/dashcommerce/commit/b2985f38bf46c763621aa52b0fc1f8ad8b6a9e31) Thanks [@alexasomba](https://github.com/alexasomba)! - Calculate dashboard revenue from captured payments minus refunds, using payment dates and every page of matching orders. Count all past-due subscriptions independently of the preview list.

- [#164](https://github.com/emdashCommerce/dashcommerce/pull/164) [`7288769`](https://github.com/emdashCommerce/dashcommerce/commit/7288769948c3389edf1e3e5038f5a69dec3a7d66) Thanks [@moset15](https://github.com/moset15)! - Editors can open the admin pages. Admin routes that Editors use now declare EmDash's `plugins:read` permission, so EmDash no longer refuses them with "Insufficient permissions". Refunds, payment settings, vendor payouts (including the marketplace switch and the platform fee in Settings), subscription changes and marking an order refunded stay with Admins. Editors can now edit coupons, shipping and tax rates, the tax mode and currencies, and set other order statuses, none of which moves money.

- [#161](https://github.com/emdashCommerce/dashcommerce/pull/161) [`6bdb59d`](https://github.com/emdashCommerce/dashcommerce/commit/6bdb59d0cf5bca19cce14487fd41639bd93c1a2e) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 1.7.0 and 1.7.1. Ship `patches/emdash@1.7.0.patch` and `patches/emdash@1.7.1.patch` (same request-body clone and raw Response passthrough as 1.6.0, retargeted at each release's hashed dist files). Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.8.0` so create-emdash 1.7 installs pass peer checks. Keep the 0.37 line. Cap below 1.8 so the next untested EmDash minor is still rejected. Point the starter at `emdash` / `@emdash-cms/cloudflare` ^1.7.1 and refresh its migrations snapshot through `100_options_prefix_index`.

- [#145](https://github.com/emdashCommerce/dashcommerce/pull/145) [`303ec4b`](https://github.com/emdashCommerce/dashcommerce/commit/303ec4ba11f8216ff4ae0a0dccabcd34f2903aae) Thanks [@alexasomba](https://github.com/alexasomba)! - Include signed links for newly issued download grants in paid order receipts. Download redirects omit the referrer to keep the signed token out of the destination request.

- [#140](https://github.com/emdashCommerce/dashcommerce/pull/140) [`3adf1ab`](https://github.com/emdashCommerce/dashcommerce/commit/3adf1abdcb00bb55b9475f5f9d11f756e7b49a05) Thanks [@moset15](https://github.com/moset15)! - Make the postcode optional at checkout. Shipping zones match on country and region only, and many addresses have no postcode, but `cart/shipping-location` answered 400 without one and `checkout/create-session` refused a ship-to address without one. Both now need only the country; a postcode that is given is still stored, for tax rates that match on postcode prefixes. The postcode field in `HostedCheckoutForm` and the shipping and billing postcode fields in the starter's embedded checkout form are marked optional, and the billing postcode is no longer required when billing differs from shipping. With no postcode, table tax now skips rates limited to a postcode instead of applying all of them.

- [#115](https://github.com/emdashCommerce/dashcommerce/pull/115) [`73e6fc6`](https://github.com/emdashCommerce/dashcommerce/commit/73e6fc6a4846480ba2f98968486f55b271fc208f) Thanks [@alexasomba](https://github.com/alexasomba)! - Refuse `stripe_tax` checkout with a non-Stripe provider instead of charging the pre-tax total.

  Stripe Tax is calculated by Stripe at checkout, so core returns zero tax for `taxMode: "stripe_tax"`. A provider that ignores `automatic_tax` would silently undercharge. `checkout/create-session` now returns `409 stripe_tax_requires_stripe` and asks the merchant to switch to flat/table tax or to Stripe.

- [#143](https://github.com/emdashCommerce/dashcommerce/pull/143) [`40e8dd0`](https://github.com/emdashCommerce/dashcommerce/commit/40e8dd0ea7a302c9afc9d9647ae5e2f0ac990d72) Thanks [@alexasomba](https://github.com/alexasomba)! - Require a valid selection for variable products when adding a cart line and before taking payment for a saved cart.

- [#132](https://github.com/emdashCommerce/dashcommerce/pull/132) [`bebb752`](https://github.com/emdashCommerce/dashcommerce/commit/bebb752d2d15b4595777e9b0759d6256d4e60fb3) Thanks [@moset15](https://github.com/moset15)! - Show the shipping options once on hosted checkout. The order summary listed them as radio buttons while `HostedCheckoutForm` also asked for a choice in its shipping step. `CheckoutSidebar` and `CheckoutSidebarIsland` take a new `shippingPicker` prop (default `true`, so existing pages are unchanged). With `shippingPicker={false}`, the summary doesn't list or fetch the options and shows the chosen one in its totals, for example "Shipping · Standard delivery", with "Free" for a zero-priced option. The starter turns the picker off for the hosted form and keeps it for the embedded Stripe form, which has no shipping step of its own.

- [#157](https://github.com/emdashCommerce/dashcommerce/pull/157) [`8d3d247`](https://github.com/emdashCommerce/dashcommerce/commit/8d3d2476873d3710565442b5925c49f52093d299) Thanks [@moset15](https://github.com/moset15)! - The storefront currency picker says "Empty your cart to change currency." next to it while the cart has items, not only in a tooltip. The starter's demo copy no longer promises free shipping over $75 or names Stripe, since shipping comes from the shop's zones and the provider is the shop's choice.

- [#150](https://github.com/emdashCommerce/dashcommerce/pull/150) [`4f3ef49`](https://github.com/emdashCommerce/dashcommerce/commit/4f3ef491ae647822166427daa8ea8e78d9e448a8) Thanks [@moset15](https://github.com/moset15)! - Record Stripe subscription invoices on current Stripe API versions. From API version 2025-03-31 an invoice names its subscription under `parent.subscription_details` instead of `subscription`, so `invoice.paid` and `invoice.payment_failed` were ignored: no invoice rows, no renewal email, and a failed renewal didn't mark the subscription past due. Both shapes are read now, and the period comes from the invoice's subscription lines (the invoice's own period is a single moment on the first invoice).

- [#138](https://github.com/emdashCommerce/dashcommerce/pull/138) [`5183bee`](https://github.com/emdashCommerce/dashcommerce/commit/5183beed49c1b23448fac67aba6835500955def4) Thanks [@moset15](https://github.com/moset15)! - Confirm Stripe subscription checkouts on the thank-you page. A paid subscription-mode `checkout.session.completed` now creates the first-period order (stock, coupon usage, lock release, receipt and download grants as for any order) and links it to the subscription whichever webhook lands first. Before, the page said "We couldn't confirm your payment" after every Stripe subscription checkout, because no order existed and the draft had been deleted. Webhook retries and `invoice.paid` / `payment_intent.succeeded` for the first invoice never add a second order. The first order records the PaymentIntent that paid the first invoice, so it can be refunded from the admin. A free-trial checkout creates an order for 0 (the items, a trial discount, no shipping or tax yet), including when Stripe reports it as paid with an amount of 0. A `customer.subscription.*` event that arrived before the customer was known no longer leaves the subscription's customer blank: the next event, or the checkout session, fills it in.

- [#137](https://github.com/emdashCommerce/dashcommerce/pull/137) [`7ec9bbe`](https://github.com/emdashCommerce/dashcommerce/commit/7ec9bbe3e3aa5dfc95312aa015c7a950655d6f8b) Thanks [@moset15](https://github.com/moset15)! - Store a Stripe subscription as `paused` when its collection is paused. Pausing sets `pause_collection`, but Stripe keeps the status `active`, so the row stayed Active and the admin's Resume button never appeared. An active or trialing subscription with `pause_collection` set is now stored as `paused`, and goes back to its Stripe status once collection resumes. Other statuses (such as `past_due`) are kept as Stripe sends them.

- [#136](https://github.com/emdashCommerce/dashcommerce/pull/136) [`f8b9aea`](https://github.com/emdashCommerce/dashcommerce/commit/f8b9aea020a67a095a6a53c6f583f9a6f3bc7e3c) Thanks [@moset15](https://github.com/moset15)! - Store a Stripe subscription's billing period from its subscription item, where Stripe API versions from 2025-03-31 send it, with the subscription's own `current_period_start` / `current_period_end` as the fallback for older versions. Before, both were missing on current versions and fell back to "now", so the admin showed the period ending the day it started and the cancel dialog gave the wrong end date. With several items, the period that ends first is used; an event with no period keeps the stored one.

- [#130](https://github.com/emdashCommerce/dashcommerce/pull/130) [`726f4ae`](https://github.com/emdashCommerce/dashcommerce/commit/726f4ae71e0e972e967c789d11457d855a5b016a) Thanks [@moset15](https://github.com/moset15)! - Let a Stripe hosted checkout start for a subscription cart with a shipping method. Stripe refuses `shipping_options` outside payment mode, so a physical subscription with any shipping method chosen (even free local pickup) failed with "Payment couldn't start". In subscription mode the Stripe provider now leaves free shipping out and charges paid shipping as a "Shipping · <method>" line item that recurs with the subscription, so every period's delivery is charged. Shipping address collection is unchanged. Under Stripe Tax that line uses the account's default product tax code rather than Stripe's shipping tax code. Payment-mode checkouts and other providers are unchanged.

- [#129](https://github.com/emdashCommerce/dashcommerce/pull/129) [`b3d6954`](https://github.com/emdashCommerce/dashcommerce/commit/b3d69546df1cf3a56c80f1a1f8868dd8c74ef0ba) Thanks [@moset15](https://github.com/moset15)! - Read a product's subscription settings whether they're written in snake_case (`interval_count`, `trial_days`, `stripe_price_id`) or camelCase. Checkout reads camelCase, so snake_case settings were dropped: a product set to bill every 3 months was billed monthly on Stripe (the count fell back to Stripe's default of 1), and a snake_case trial was ignored. The demo catalogue and starter seed, which used `interval_count`, now use camelCase.

- [#131](https://github.com/emdashCommerce/dashcommerce/pull/131) [`916ec98`](https://github.com/emdashCommerce/dashcommerce/commit/916ec987cb628cc4fe72098623e672c7ab774a53) Thanks [@moset15](https://github.com/moset15)! - Name a subscription's billing period properly in the admin and the customer portal: "/ 3 months" (was "/ 3 month"), "/ month" (was "/ 1 month" on the past-due widget and the customer page), and "every 3 months" in the portal.

- [#163](https://github.com/emdashCommerce/dashcommerce/pull/163) [`39d44a6`](https://github.com/emdashCommerce/dashcommerce/commit/39d44a6bc71f21365152bed4d82a35f6abf36d24) Thanks [@moset15](https://github.com/moset15)! - Apply the tax table. With the tax mode set to "Rate table", carts and checkout charged no tax: `recalculate()` only uses table rates through a `taxResolver`, and the cart and checkout routes never supplied one, so the rates on the Tax page were never read. Both routes now load the shop's `tax_rates` and match them against the order's address (the shipping address, or billing for digital carts) under the `standard` tax class, so tax lines appear on the cart and are included in the amount the payment provider charges.

  Matching follows the rate's fields: country always, region only when the rate names one, and a postcode prefix only when the address has a postcode. Country and region compare without case, postcodes without case or spaces. Hosted checkout's location step now asks for an optional state or region, so region rates (US states, for example) apply there too. Shipping zones now match country and region the same way, so a state typed in lower case still finds its zone. Until the customer gives an address, no table tax is added: a digital-only cart that reaches hosted checkout without one pays no table tax. Flat and Stripe Tax modes are unchanged.

- [#125](https://github.com/emdashCommerce/dashcommerce/pull/125) [`9bfbd61`](https://github.com/emdashCommerce/dashcommerce/commit/9bfbd611331ae01b70de7c73d2387bfea2a605c5) Thanks [@alexasomba](https://github.com/alexasomba)! - Declare `request.body: "text"` on `checkout/webhook` so Stripe and other providers verify HMAC over the exact payload via `ctx.input`, without requiring the EmDash body-clone patch for webhooks.

## 0.5.0

### Minor Changes

- [#99](https://github.com/emdashCommerce/dashcommerce/pull/99) [`6f81f05`](https://github.com/emdashCommerce/dashcommerce/commit/6f81f05756a5dc97710b4dfc071a09925a4bc481) Thanks [@alexasomba](https://github.com/alexasomba)! - Let a payment provider save a browser public key.

  - `PaymentProviderCredentials.publicKey` and `credentialFields.publicKey`, saved as `settings:<id>PublicKey` and validated against the prefixes the provider declares. Providers that need it for on-page checkout (Flutterwave Inline) can hand it to their browser client; nothing else changes for providers that do not.
  - Settings shows the field only for a provider that declares it, beside the secret key and webhook secret. A provider that does not declare one cannot have a public key saved, and its settings row is unchanged.
  - `loadPaymentProviderCredentials` returns `publicKey` when one is set.

- [#101](https://github.com/emdashCommerce/dashcommerce/pull/101) [`422fc82`](https://github.com/emdashCommerce/dashcommerce/commit/422fc821ff59adf8de5f6eb5da534d489d47950a) Thanks [@alexasomba](https://github.com/alexasomba)! - Let a payment provider split one payment across vendor payout accounts.

  - `capabilities.splits` and `InitCheckoutInput.allocations` / `platformRemainderMinor`. Core computes exact per-vendor minor amounts from trusted cart prices and the vendor's platform fee; a provider only routes them to the account reference core supplies.
  - `Vendor.paymentAccounts`, keyed by provider id, for providers other than Stripe: `accountReference`, `status`, and an optional settlement currency and label. Stripe Connect keeps its existing fields.
  - `Vendor.stripeAccountId` is optional. A vendor paid through another provider omits it, so a shop without Stripe can create more than one vendor; a missing field is NULL, so the unique index does not clash.
  - A cart-wide discount comes out of the platform remainder, matching the Connect plan; a discount larger than that remainder is refused with a readable 409 instead of silently reducing a vendor's payout.
  - `admin/vendors/item` accepts `POST` to create a vendor without Stripe, and `PATCH` with `paymentAccount` / `paymentAccounts` to add, replace or remove a provider account. Vendor routes open when Connect is on **or** a split-capable provider is registered.
  - Settings exposes each provider's `capabilities`. The Vendors page adds a vendor and edits payout accounts when a split-capable provider is active, without requiring Stripe.
  - A vendor cart is refused with a readable 409 when the active provider cannot split, or when a vendor has no active account for it, instead of silently charging the platform account.

### Patch Changes

- [#91](https://github.com/emdashCommerce/dashcommerce/pull/91) [`05f9d34`](https://github.com/emdashCommerce/dashcommerce/commit/05f9d34b55e8b8b33f6534202365a6100c5671a2) Thanks [@moset15](https://github.com/moset15)! - Docs: an on-page checkout's `client` data is public. `create-session` sends it to the browser, so provider authors must never put a secret key or webhook secret in it.

- [#93](https://github.com/emdashCommerce/dashcommerce/pull/93) [`07f19e7`](https://github.com/emdashCommerce/dashcommerce/commit/07f19e7667a23f86e64ba51cd5b3f1dcf703aede) Thanks [@moset15](https://github.com/moset15)! - The log line for a skipped duplicate webhook now reads "Webhook deduped" and names the provider, instead of "Stripe webhook deduped" for every provider. Its fields are now `providerId`, `eventId` (was `stripeEventId`) and `type`.

- [#92](https://github.com/emdashCommerce/dashcommerce/pull/92) [`016dc31`](https://github.com/emdashCommerce/dashcommerce/commit/016dc31f571768086aa4e5978219a182a6155cc6) Thanks [@moset15](https://github.com/moset15)! - Settings refuse a `paymentProvider` that isn't registered on the server, with a 400 that names the registered providers. Before, a typo or a provider whose package wasn't imported saved fine and then failed at checkout.

## 0.4.0

### Minor Changes

- [#83](https://github.com/emdashCommerce/dashcommerce/pull/83) [`b183450`](https://github.com/emdashCommerce/dashcommerce/commit/b183450d963a4daafc0377034772942321135b54) Thanks [@moset15](https://github.com/moset15)! - Checkout follows the active payment provider instead of assuming Stripe.

  - New provider flag `collectsCustomerDetails` (Stripe sets it). For providers whose page collects neither email nor address, `create-session` answers 409 `customer_details_required` until the cart has them, and `HostedCheckoutForm` asks for email, name, phone and address (country only for digital carts), saved through `cart/contact`.
  - `HostedCheckoutForm` names the provider on its button and shows readable errors when a route crashes (EmDash wraps those as `{ error: { code, message } }`), which used to show `[object Object]` for Stripe too.
  - `config-check` reports `paymentProvider`.
  - Starter: checks the active provider's keys, and the cart and announcement copy no longer name Stripe.

  Stripe stores see no change.

- [#82](https://github.com/emdashCommerce/dashcommerce/pull/82) [`35d1319`](https://github.com/emdashCommerce/dashcommerce/commit/35d13194351b1c62dba751e120f2991669c6dfe5) Thanks [@moset15](https://github.com/moset15)! - A refund that fails at the payment provider no longer counts against its order.

  - When a provider reports a pending refund as failed (`refund.updated`), core takes its amount back off the order's refunded total, works out the payment and order status again, and takes back any stock the refund put back. With no refund left counting, the order returns to the status it had before its first refund (refunds now record it as `orderStatusBefore`). Stock that has been sold again is not taken back; that is logged.
  - A refund the provider fails straight away is recorded as failed and changes nothing on the order: no totals, no restock, no refund email.
  - The failed refund stays on the order, marked failed, and is logged as an error.
  - New inventory ledger reason `refund_failed`.

- [#84](https://github.com/emdashCommerce/dashcommerce/pull/84) [`3e6be0e`](https://github.com/emdashCommerce/dashcommerce/commit/3e6be0e239aba720879ff036bd58501ee6762b5a) Thanks [@moset15](https://github.com/moset15)! - On-page ("embedded") checkout for any provider that offers it, not only Stripe.

  - Providers declare `checkoutStyles` (`hosted`, `on_page`); `initCheckout` receives `checkoutStyle` and may return an `on_page` result with `client` data for the provider's browser client. Stripe declares both, and its Elements flow is unchanged.
  - With `checkoutMode` embedded, `create-session` returns `{ kind: "on_page", client, returnUrl }` for a provider that supports it, and a 409 naming the provider for one that doesn't. Redirect results gain `kind: "redirect"`.
  - `HostedCheckoutForm` opens the provider's client from `window.DashCommerceCheckoutClients` (`OnPageCheckoutClient`). Its callbacks only move the customer; the order is still created only from the signed webhook.
  - Settings offers "How customers pay" (hosted or on your page) for a provider that supports both.

- [#81](https://github.com/emdashCommerce/dashcommerce/pull/81) [`1ab91de`](https://github.com/emdashCommerce/dashcommerce/commit/1ab91def69feb2709d6a0933bffeffe635ef2496) Thanks [@moset15](https://github.com/moset15)! - Make non-Stripe payment providers usable on a live site.

  - `dashcommerce({ allowedHosts })` adds a provider's API hosts to Stripe's. Without it the hosts are unchanged.
  - The settings API saves `<id>SecretKey` and `<id>WebhookSecret` for registered providers, validated against the prefixes a provider declares in `credentialFields` and masked like Stripe's. `GET admin/settings` lists registered providers under `_providers`. Settings shows a Payment provider card with a picker when a provider other than Stripe is registered.
  - A provider can declare `checkConnection`, a read-only check of its saved keys. Settings then shows a "Test connection" button for it, like Stripe's.
  - `verifyWebhook` receives every request header and the provider's saved credentials (for headers signed with the API key rather than the webhook secret), and a provider can declare `webhookHeaders` for routing. `stripe-signature` stays reserved for Stripe.
  - A new normalised event, `refund.updated`, moves a provider's pending refund to `succeeded` or `failed`.
  - A webhook retry is now processed when the first delivery failed only because the payment could not be confirmed with the provider (`getPaymentStatus`, or Stripe's PaymentIntent retrieve on `checkout.session.completed`). Before, it was answered as a duplicate and the order was never created. Other handler failures still keep the retry deduplicated.

### Patch Changes

- [#80](https://github.com/emdashCommerce/dashcommerce/pull/80) [`37ab841`](https://github.com/emdashCommerce/dashcommerce/commit/37ab841b29160be5a08a61e3d25e5a109e87603b) Thanks [@moset15](https://github.com/moset15)! - Make the admin readable in EmDash's dark mode ([#44](https://github.com/emdashCommerce/dashcommerce/issues/44)). Admin pages, fields and widgets now take their colours from EmDash's theme tokens, so they follow the host's light or dark mode. Light fallbacks cover hosts without those tokens, and the existing `--dc-*` variables still override. Status badge colours are unchanged.

- [#90](https://github.com/emdashCommerce/dashcommerce/pull/90) [`014afff`](https://github.com/emdashCommerce/dashcommerce/commit/014afff43cb36c3fa7eadeb77e14008b2030326d) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 1.6.0. Ship `patches/emdash@1.6.0.patch` (same raw Response passthrough and request body clone fix as 1.5.0, retargeted at 1.6.0's hashed dist files `routes-BScyES_G.mjs` and `http-route-dispatch-Y8bwyixm.mjs`). Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.7.0` so create-emdash 1.6 installs pass peer checks. Cap below 1.7 so the next untested EmDash minor is still rejected. Point the starter at `emdash` / `@emdash-cms/cloudflare` ^1.6.0 and refresh its migrations snapshot through `098_user_last_login`.

- [#77](https://github.com/emdashCommerce/dashcommerce/pull/77) [`d134af0`](https://github.com/emdashCommerce/dashcommerce/commit/d134af02478a3b56ecdab7cfcabae8254bbff548) Thanks [@moset15](https://github.com/moset15)! - Only offer shipping methods priced in the cart's currency. A flat-rate or local-pickup method in another currency (or a free-shipping threshold set in another currency) used to be offered, and choosing it failed with a 500 (`CurrencyMismatchError`). It is now left out, like weight-based methods already were.

## 0.3.6

### Patch Changes

- [#87](https://github.com/emdashCommerce/dashcommerce/pull/87) [`635d3eb`](https://github.com/emdashCommerce/dashcommerce/commit/635d3ebc46cb3260938cd1911dd8154fa4a759aa) Thanks [@cavewebs](https://github.com/cavewebs)! - Republish of 0.3.5 from a clean build. 0.3.5 shipped a stale runtime version check that rejected EmDash 1.4 and 1.5, and lost the dashcommerce-merge-seed command. 0.3.6 supports EmDash up to 1.5 (peer <1.6.0) with the 1.5.0 patch.

## 0.3.5

### Patch Changes

- [#70](https://github.com/emdashCommerce/dashcommerce/pull/70) [`00d81ad`](https://github.com/emdashCommerce/dashcommerce/commit/00d81add96f0a643b47396eba9dfc8134f46bfbe) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 1.5.0. Ship `patches/emdash@1.5.0.patch` (same raw Response passthrough and request body clone fix as 1.4.0, retargeted at 1.5.0's hashed dist files `routes-QcHRiebw.mjs` and `http-route-dispatch-BsjkWBZF.mjs`). Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.6.0` so create-emdash 1.5 installs pass peer checks. Cap below 1.6 so the next untested EmDash minor is still rejected. Point the starter at `emdash` / `@emdash-cms/cloudflare` ^1.5.0, refresh its migrations snapshot, and type PortableText `value` for 1.5.0's stricter `emdash/ui` props.

- [#69](https://github.com/emdashCommerce/dashcommerce/pull/69) [`2577cbf`](https://github.com/emdashCommerce/dashcommerce/commit/2577cbf531cd81f551921a4bce6dcb6323d01fd9) Thanks [@robertmonroe](https://github.com/robertmonroe)! - Stop `GET /orders/by-draft` from returning the full stored order ([#68](https://github.com/emdashCommerce/dashcommerce/issues/68)). The route is public and its draft id travels in the thank-you URL, so the `ready` response now carries only what the thank-you page renders: order id, number, status, currency, total, a masked customer email, and each item's id, name, quantity and total. Addresses, Stripe ids, IP address, user agent, coupon codes, notes, metadata and vendor data are no longer exposed. The receipt line on the thank-you page now shows the masked email (`j***@example.com`).

- [#72](https://github.com/emdashCommerce/dashcommerce/pull/72) [`f94864a`](https://github.com/emdashCommerce/dashcommerce/commit/f94864ab690680c14a37602a07960e0e96751b5a) Thanks [@cavewebs](https://github.com/cavewebs)! - Stop public review and subscription routes from returning stored records. `GET /reviews/list` and `GET /reviews/item` now return an allowlisted shape (id, rating, title, body, display name, createdAt, verifiedPurchase) so customer email, customerId and moderation metadata never reach the storefront. `GET /subscriptions/state` returns only the portal island fields (status, amount, interval, period end, cancel-at-period-end) and no longer includes stripeSubscriptionId or customerId. Cancel/pause/resume still run; they echo Stripe status, not Stripe ids.

## 0.3.4

### Patch Changes

- [#65](https://github.com/emdashCommerce/dashcommerce/pull/65) [`32f4f57`](https://github.com/emdashCommerce/dashcommerce/commit/32f4f577535c7216b9e173066ee22058a671bea4) - Republish with a fresh build so the shipped dist matches main (EmDash peer `<1.5.0` / runtime version-check). npm 0.3.3 incorrectly shipped the 0.3.2 dist. See [#63](https://github.com/emdashCommerce/dashcommerce/issues/63).

## 0.3.3

### Patch Changes

- [#60](https://github.com/emdashCommerce/dashcommerce/pull/60) [`37b9afc`](https://github.com/emdashCommerce/dashcommerce/commit/37b9afcba62db4d34fb40660c954721d13fc7166) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 1.4.0. Ship `patches/emdash@1.4.0.patch` (same raw Response passthrough and request body clone fix as 1.3.1, retargeted at 1.4.0's hashed dist files). Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.5.0` so create-emdash 1.4 installs pass peer checks. Cap below 1.5 so the next untested EmDash minor is still rejected.

## 0.3.2

### Patch Changes

- [#47](https://github.com/emdashCommerce/dashcommerce/pull/47) [`cbd16cb`](https://github.com/emdashCommerce/dashcommerce/commit/cbd16cb3e48949340a49d14da2c65abc250fa975) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 1.3.0 and 1.3.1. Ship `patches/emdash@1.3.0.patch` and `patches/emdash@1.3.1.patch` (same raw Response passthrough and request body clone fix as 1.2.0, retargeted at each release's hashed dist files). Cap the EmDash peer range at `>=0.37.0 <0.38.0 || >=1.1.0 <1.4.0` so untested EmDash releases are rejected instead of silently dropping Set-Cookie and breaking webhooks.

  Fix EmDash version detection so the compatibility check actually runs. `dashcommerce()` now detects the installed EmDash version and passes it to the plugin. If that version is in range but has no shipped patch (for example 1.3.2), DashCommerce prints a loud warning in the dev/build terminal and again at plugin init. Versions outside the supported range now fail at plugin init, as the check intended.

## 0.3.1

### Patch Changes

- [#45](https://github.com/emdashCommerce/dashcommerce/pull/45) [`7a156cb`](https://github.com/emdashCommerce/dashcommerce/commit/7a156cb3f7729bb85f676a9653ea6dc350f08e4f) Thanks [@cavewebs](https://github.com/cavewebs)! - Match checkout sidebar radios to `methodId` from `cart/shipping-methods`, and broadcast shipping-method cart updates as silent so the cart drawer does not cover checkout.

- [#45](https://github.com/emdashCommerce/dashcommerce/pull/45) [`4b1f2a1`](https://github.com/emdashCommerce/dashcommerce/commit/4b1f2a1fe967df89cdd90259ff03dd92d903bdfc) Thanks [@cavewebs](https://github.com/cavewebs)! - Preserve raw Web `Response` objects on EmDash 1.2 (cart `Set-Cookie`, Stripe webhook bodies) without defaulting `response: "raw"`, which fails typecheck on 0.37 and strips cookies on unpatched 1.x. Ship a version-exact 1.2.0 patch that clones the request body and duck-types `Response`, warn when the host version has no matching patch, and fail loudly if a webhook arrives with the body already consumed.

  Thanks [@moset15](https://github.com/moset15) for the original routing fix in [#42](https://github.com/emdashCommerce/dashcommerce/issues/42).

- [#45](https://github.com/emdashCommerce/dashcommerce/pull/45) [`12fd4e5`](https://github.com/emdashCommerce/dashcommerce/commit/12fd4e5d4f03f9329ec4d6dc46b709f738d235aa) Thanks [@cavewebs](https://github.com/cavewebs)! - Stop the shipping admin page from crashing when `data.methods` (or zones/classes) is missing. A flattened EmDash success envelope used to throw `can't access property Symbol.iterator, data.methods is undefined`. Empty lists render instead.

  Closes [#43](https://github.com/emdashCommerce/dashcommerce/issues/43).

## 0.3.0

### Minor Changes

- [#40](https://github.com/emdashCommerce/dashcommerce/pull/40) [`67c3c34`](https://github.com/emdashCommerce/dashcommerce/commit/67c3c3443d1fdb8890359137030cce17b5bebcfa) Thanks [@cavewebs](https://github.com/cavewebs)! - Add a gateway-agnostic PaymentProvider seam (`@dashcommerce/core/payment-provider`) with a Stripe adapter and test mock, so additional processors can plug into hosted checkout, webhook verification, and refunds without forking core.

  Hosted `checkout/create-session`, `checkout/webhook`, and admin refunds now go through `resolveProvider()` (default `"stripe"`). Checkout session ids and PaymentIntent ids are separate (`checkoutReference` / `paymentReference`); webhook dedupe uses `providerEventId` (Stripe `event.id`); refunds require an explicit `refundRequestId`; duplicate provider registration throws unless `override: true` is passed.

  Refunds load credentials by `order.providerId` (no silent Stripe fallback, admin no longer requires a Stripe key). Webhooks route by signature header so in-flight Stripe events still verify after a provider switch. Captured amount **and** currency are reconciled (hold/withhold on mismatch); non-Stripe hosted checkout 409s coupons/Connect/subs unless the adapter declares support.

  Thanks [@moset15](https://github.com/moset15) / FIKANOVA for the original PaymentProvider design in [#18](https://github.com/emdashCommerce/dashcommerce/issues/18).

## 0.2.2

### Patch Changes

- [#36](https://github.com/emdashCommerce/dashcommerce/pull/36) [`2b462ee`](https://github.com/emdashCommerce/dashcommerce/commit/2b462ee05cd09a1a94968fbd4589795aded8a8e9) Thanks [@cavewebs](https://github.com/cavewebs)! - Widen the `emdash` peer to `>=0.37.0 <0.38.0 || >=1.1.0 <2.0.0` so current EmDash 1.x installs pass peer checks without bricking 0.37.x. The runtime compatibility check matches that range (skipping untested 0.38–0.42 and the mistaken `emdash@1.0.0` publish). Dual-version patches keep Stripe webhook raw-body reads and raw `Response` passthrough working on both 0.37.0 and 1.1.0.

## 0.2.1

### Patch Changes

- [#34](https://github.com/emdashCommerce/dashcommerce/pull/34) [`55ca9fa`](https://github.com/emdashCommerce/dashcommerce/commit/55ca9fa5408619f717c92ff020e59ce04a49a4cd) Thanks [@cavewebs](https://github.com/cavewebs)! - Harden checkout and Stripe webhook payment integrity: verify variant ownership, re-resolve coupon/shipping amounts at checkout, require paid payment status (incl. async success), and reconcile PaymentIntent amounts; fix hosted Checkout Session tax/discount line items.

- [#26](https://github.com/emdashCommerce/dashcommerce/pull/26) [`bcdad21`](https://github.com/emdashCommerce/dashcommerce/commit/bcdad21b6519442c5f62bdf6b5382179f69d5570) Thanks [@cavewebs](https://github.com/cavewebs)! - Railway/reverse-proxy: use configured public site URL for Stripe success/cancel and portal return URLs instead of request.origin which can be localhost:PORT

## 0.2.0

### Minor Changes

- [#23](https://github.com/emdashCommerce/dashcommerce/pull/23) [`ef8360b`](https://github.com/emdashCommerce/dashcommerce/commit/ef8360be32b6f99fd07cc3b0a47cb913c96e724c) Thanks [@cavewebs](https://github.com/cavewebs)! - Upgrade to EmDash 0.37.0 with comprehensive auto-update safety system.

  **Breaking Change**: Minimum EmDash version is now `0.37.0` (peer dependency updated from `>=0.28.0 <0.29.0` to `>=0.37.0 <0.38.0`). This is a breaking change for consumers on EmDash 0.28-0.36.

  **EmDash 0.37 Upgrade**:

  - All EmDash dependencies upgraded from 0.28.x to 0.37.0 across the monorepo
  - Ported EmDash patch for request.clone().json() and Response passthrough to 0.37.0 structure
  - Fixed Node.js build by externalizing Cloudflare Workers runtime modules (`cloudflare:sockets`, etc.) that EmDash 0.37 imports conditionally

  **Auto-Update Safety System** (prevents silent breakage on future EmDash updates):

  1. **Runtime Compatibility Check**: New `version-check.ts` module validates EmDash version at plugin initialization, providing clear error messages when version is incompatible
  2. **Renovate Configuration**: Auto-merges EmDash patch/minor updates when CI passes; requires manual review for major versions
  3. **CI Compatibility Matrix**: Tests DashCommerce against all supported EmDash versions in parallel

  **Supported EmDash Range**: This release supports `0.37.0 <= version < 0.38.0`. Future EmDash updates will be gated by CI and runtime compatibility checks.

  All typechecks, builds, and tests pass on EmDash 0.37.0.

### Patch Changes

- [#16](https://github.com/emdashCommerce/dashcommerce/pull/16) [`b865dd7`](https://github.com/emdashCommerce/dashcommerce/commit/b865dd78bfb2b4d6805c7aa9526d85819da7a5ee) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 0.28.

  Migrate from emdash 0.6 to 0.28.1. The plugin now builds its native
  `ResolvedPlugin` via `definePlugin` with single-argument `RouteContext`
  handlers (emdash's native route shape) instead of `adaptSandboxEntry`, whose
  0.28 form flattens the request and would break the Stripe webhook's raw-body
  signature check. Capability names are updated to the current vocabulary
  (`network:request`, `content:read`, `content:write`, `media:read`,
  `users:read`), and the emdash peer range is now `>=0.28.0 <0.29.0`.

  The bundled emdash patch is re-authored for 0.28.1: plugin route handlers may
  still return a raw `Response` (cookies, redirects, webhook 200s), and the raw
  request body is preserved so `ctx.request.text()` works for Stripe webhook
  signature verification.

  The starter adds a Cloudflare Worker entry (`src/worker.ts`) plus a Cron
  Trigger so plugin cron — abandoned-cart recovery, subscription dunning, and
  stock-lock sweeps — runs on Workers (emdash 0.19+ drives cron from a
  `scheduled()` handler, not request side effects).

## 0.1.4

### Patch Changes

- [#12](https://github.com/emdashCommerce/dashcommerce/pull/12) [`321e810`](https://github.com/emdashCommerce/dashcommerce/commit/321e810383dc784f9e8f0512dba55a309eae3336) Thanks [@cavewebs](https://github.com/cavewebs)! - Upgrade to emdash 0.6.0.

  - `@dashcommerce/core`: widen `emdash` peer range to `>=0.5.0 <0.7.0`. Bump the bundled devDeps (`emdash`, `@emdash-cms/admin`) to `^0.6.0` so the package builds against current types. No public API changes.
  - `@dashcommerce/starter`: bump `emdash` and `@emdash-cms/cloudflare` to `^0.6.0`. 0.6's [release fix for `syncSearchState` FTS-during-field-creation](https://github.com/emdash-cms/emdash/pull/595) eliminates the partial-DDL issue that was truncating collection schemas on Cloudflare D1 setup and throwing mid-seed on Postgres. Storefront surfaced zero typecheck errors on the upgrade — no porting required.

  Stripe webhook body-clone patch regenerated for 0.6 (`patches/emdash@0.6.0.patch`) since the upstream `request.clone().json()` fix still isn't in place.

All notable changes to this package are documented here and in the [monorepo CHANGELOG.md](../../CHANGELOG.md).

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.3] — 2026-04-20

- Widened `emdash` peer range to `>=0.4.0 <0.6.0` — consumers on emdash 0.5 (needed for the Cloudflare D1/R2 adapters in `@emdash-cms/cloudflare`) are supported alongside existing 0.4 installs.

## [0.1.2] — 2026-04-20

- **`dashcommerce-merge-seed --with-demo-catalog`**: append 6 demo products (one per product type) + curated `product_category` / `product_tag` terms. Idempotent by product `id`.
- `mergeDashCommerceSeed(seed, { withDemoCatalog })` programmatic API mirrors the flag.
- New exports: `DEMO_PRODUCTS`, `DEMO_PRODUCT_CATEGORY_TERMS`, `DEMO_PRODUCT_TAG_TERMS`, `DemoProductEntry`, `DemoTaxonomyTerm`.
- Fixed admin Settings page crash when `_secrets` is not yet populated on a fresh install.
- Fixed admin Reports page crash when no paid orders exist in the selected range.
- Build: registered `node:*` as explicit externals so the Node-only CLI entry no longer warns under `platform: "neutral"`.
- See monorepo **CHANGELOG.md** for details.

## [0.1.1] — 2026-04-19

- **`dashcommerce-merge-seed`**: CLI binary merges `products` collection + product taxonomies into the host `seed.json` (dedupe by slug / name). Export `mergeDashCommerceSeed()` for programmatic use.
- See monorepo **CHANGELOG.md** for details.

## [0.1.0] — 2026-04-19

- Initial public npm release. See monorepo **CHANGELOG.md** for full feature list.
- `DASHCOMMERCE_VERSION` in `src/index.ts` matches this package version.

## [0.0.8] and earlier

- Internal / pre-publish builds; see git history.
