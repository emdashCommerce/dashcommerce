---
"@dashcommerce/core": minor
---

One payment is now divided between you and your vendors the same way on every payment provider. **This changes what vendors are paid on existing marketplace stores. Read the two provider sections before you upgrade.**

The rule, for each vendor in an order:

- Your fee is your fee percent of the vendor's items after discounts, rounded to the nearest minor unit. Shipping and tax carry no fee.
- The vendor is paid their items, less their part of the discounts, plus their shipping fee, plus the tax on their part of the order, less your fee.
- You keep your fee and nothing else from a vendor's items. Your own products' money stays with you, with no fee and no payout.

A discount is shared between every line in the cart in proportion to its price, so a coupon now comes partly off each vendor. Tax is shared in proportion to what each seller is taxed on. All amounts are whole minor units and always add up to the amount charged. Which fee percent applies has not changed: the vendor's own if it is above 0, otherwise the store's.

**Stripe Connect.** A vendor's order is still one destination charge, and the vendor still receives the charge less your application fee. The fee is now worked out on the discounted item price, where it used to be worked out on the full price. With no coupon nothing changes. With a coupon your fee is smaller and the vendor receives more. Example: items 100.00, a 10.00 coupon, 5.00 vendor shipping, 9.00 tax and a 10% fee is a 104.00 charge. Your fee was 10.00 and the vendor received 94.00; your fee is now 9.00 and the vendor receives 95.00. A vendor whose fee is 100% is now refused at checkout, as it already was on other providers.

**Paystack, Flutterwave and other providers that split one payment.** A vendor's share used to be their full item prices less your fee; you kept all shipping and all tax, and bore every discount. A vendor's share now includes their shipping fee and their tax, and their part of any discount comes off it. The same example: the vendor used to receive 90.00 and you kept 14.00; the vendor now receives 95.00 and you keep 9.00. On a cart of vendors' items only, your fee is all you keep, and the provider's own transaction fee comes out of it. If your fee is smaller than the provider's fee, Paystack refuses the payment (the shopper sees `split_not_possible`) and Flutterwave does not split it and settles the whole payment to your main account. Check that your fee percent covers your provider's fee before upgrading. A coupon larger than your share of an order used to be refused at checkout; it is now accepted, because it comes off the vendors' shares.

With Stripe Tax, core does not know the tax until Stripe has taken the payment. The vendor on a Stripe Connect order still receives it, because they receive the charge less your fee. The order records that tax as zero in its per-seller table.

Vendors' tax is now paid to them. Whether a vendor or you must report that tax depends on your marketplace's tax position; this release only changes where the money goes.

Also in this release:

- Orders with a vendor's items record the per-seller table as `sellerSplits`: for each seller the items, discount, shipping, tax, fee percent, fee, the amount paid to the vendor and the vendor's payout account. The admin order detail API returns it. There is no screen for it yet. `Order.vendorSplits` was never written and is deprecated.
- One seller per cart where the provider needs it. Stripe Connect pays one vendor per payment, so on a Stripe Connect store `cart/items` now answers 409 `one_seller_per_cart` when a shopper adds an item from a different seller than the items already in their cart (another vendor, or your own products next to a vendor's). The cart is left as it was. `AddToCartIsland` shows the message and a "Start a new cart" button that empties the cart and adds the item. A cart that already holds several sellers is still refused at checkout, now with the same code and a clearer message. Stores on Paystack, Flutterwave or another provider that splits one payment keep taking carts from several sellers, and a Stripe store with Connect off is unchanged.
- Provider authors: `capabilities.multiSellerCheckout` says whether one checkout can pay several sellers. Missing means the same as `capabilities.splits`.
- If a cart's amounts cannot be divided exactly between its sellers, checkout is refused with a 409 before anything is charged.
