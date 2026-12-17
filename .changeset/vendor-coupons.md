---
"@dashcommerce/core": minor
---

A coupon now has an owner, and on a marketplace it discounts only its owner's products.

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
