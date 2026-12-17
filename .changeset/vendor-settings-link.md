---
"@dashcommerce/core": minor
---

Vendors can now manage their own selling settings through a link you send them, and they are emailed their part of every new order.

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
