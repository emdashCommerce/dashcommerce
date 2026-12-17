---
"@dashcommerce/core": minor
---

Vendors now have a settings page, and the Vendors page has the screens to go with it.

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
