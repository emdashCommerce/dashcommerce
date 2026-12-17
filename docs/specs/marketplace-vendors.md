# Marketplace vendors: payout location, shipping, split and coupons

Status: draft for review · Applies to: `@dashcommerce/core` after 0.9.x · Owner: DashCommerce maintainers

This spec defines the minimum a multi-vendor store needs so that vendors in different countries can sell safely: where a vendor is paid, where they ship and what it costs, how one payment is divided, and whose coupon a coupon is. It applies to every payment provider that can split a payment, through the provider contract tracked in #162.

It does not add a vendor login. Vendors act through an emailed link (§7); the operator can do the same things in admin.

## 1. Rules

These are decided. Everything else in this document follows from them.

1. **The platform takes only its fee.** On a vendor's items the platform keeps the platform fee and nothing else.
2. **The fee is charged on the discounted price.** `fee = fee % × (vendor's items − discounts on those items)`. Shipping and tax carry no fee.
3. **Shipping and tax belong to the vendor.** Each vendor is paid the shipping and the tax charged for their part of the order.
4. **Shipping is per vendor.** A cart with items from ten vendors has ten shipping fees. Each vendor decides where they ship and what it costs.
5. **A vendor chooses a payout location before they can sell**, and the choices come from the store's payment setup (§3).
6. **Same result on every provider.** Core computes the split once. A provider only routes the amounts core gives it.

## 2. Terms

- **Seller**: whoever a cart line is sold by. Either a vendor, or the platform for products with no vendor.
- **Active provider**: the store's `paymentProvider` setting, with Connect enabled when it is Stripe.
- **Payout account**: the vendor's account with the active provider. Today that is `Vendor.stripeAccountId` for Stripe and `Vendor.paymentAccounts[providerId]` for the others.
- **Seller group**: the lines of one cart that share a seller.

## 3. Payout location

### 3.1 Where the list comes from

A provider that can pay vendors declares the countries it can pay them in:

```ts
interface PaymentProvider {
	/** ISO 3166-1 alpha-2 countries where a vendor payout account can be created. */
	payoutCountries?: readonly string[] | ((ctx, credentials) => Promise<readonly string[]>);
}
```

The countries a vendor may choose are the active provider's `payoutCountries`, narrowed by an optional operator setting `vendorPayoutCountries`. A provider that declares none offers none, so its vendors cannot be onboarded until it does. Core never shows a country the active provider did not declare.

The list always comes from the provider, never from a list kept in core. A provider with an API for it reads the countries at runtime for the store's own account; Stripe does this for the platform account. A provider without one declares its countries in its package. Core caches the answer briefly and shows nothing when the provider cannot be reached.

### 3.2 On the vendor

```ts
interface Vendor {
	/** ISO-2. Chosen once, before the payout account is created. */
	payoutCountry?: string;
}
```

The payout country is chosen first and then fixed, because it decides which onboarding the vendor gets and a provider account cannot change country. Changing it means creating a new payout account.

- **Stripe**: the Express account is created with `country = payoutCountry` (`startOnboarding` already accepts a country), then the vendor finishes on Stripe's page.
- **Paystack, Flutterwave and others**: the bank form uses `listPayoutBanks(payoutCountry)`, then `resolvePayoutAccount` and `createPayoutAccount`, which already take a country.

### 3.3 When a vendor can sell

A vendor is **ready to sell** when all of these hold:

1. `payoutCountry` is set and is in the list from §3.1;
2. their payout account with the active provider is active (Stripe: `chargesEnabled`; others: `paymentAccounts[provider].status === "active"`);
3. they are not suspended (`Vendor.suspended`, new, operator-only);
4. for a physical product, they have at least one shipping rule (§4).

Core enforces this on the server at add-to-cart and again at checkout: a line whose vendor is not ready is refused with a reason the storefront can show. Storefront components hide the buy button for such products. The product editor warns, but the server check is the gate.

If the operator changes the active provider, vendors without an active account at the new one stop being ready until they onboard with it. Before that change is saved, Settings tells the operator how many vendors would stop being ready and names them, and asks for confirmation.

**Existing stores.** On upgrade, `payoutCountry` is filled from the Stripe account's country, or from the stored payout account, where one exists. A vendor already selling keeps selling; nothing is switched off by the upgrade itself.

## 4. Vendor shipping

### 4.1 Rules

```ts
interface VendorShippingRule {
	/** ISO-2 countries this rule covers. */
	countries: string[];
	/** One fee per order, per currency, in minor units. */
	fee: Record<CurrencyCode, number>;
}

interface Vendor {
	shippingRules?: VendorShippingRule[];
}
```

- A vendor ships to a country only if one of their rules lists it. No rule, no shipping. There is no "everywhere" default.
- The fee is one amount per order for that vendor, whatever the quantity. Rates by quantity, weight or class, several methods per vendor and live carrier rates are left to extensions.
- The vendor adds a fee for each currency they want to ship in, from the store's enabled currencies. A rule with no fee in the cart's currency does not apply in that currency, the same way a flat-rate method in another currency is skipped today. Core does not convert between currencies.
- A country may appear in only one rule.

### 4.2 At checkout

For each seller group, once the shopper's country is known:

- **Digital lines** need no shipping. A group that is all digital has no fee.
- **A bundle** is physical if any part of it ships.
- **Vendor group with a physical line**: find the rule for the shopper's country. If there is one, its fee is that group's shipping. If there is none, every physical line in the group is marked "does not ship to {country}" and checkout is refused until those lines are removed.
- **Platform group**: unchanged. The store's shipping zones and methods apply to the platform's own lines, and the shopper picks a method for them as today.

The cart's shipping total is the sum of the groups. The cart, checkout and receipt show one shipping row per seller. The shopper chooses nothing for vendor groups in this version.

## 5. The split

Core computes one plan for the whole cart, whichever provider is active:

| Per seller group | How |
|---|---|
| Items | sum of the group's line subtotals |
| Discount | discounts that apply to the group's lines (§6) |
| Shipping | §4 |
| Tax | tax on the group's items, plus tax on its shipping when shipping is taxed |
| Platform fee | `fee % × (items − discount)`, rounded to the nearest minor unit; vendor fee % if set, else the global one |
| Paid to the vendor | `items − discount + shipping + tax − platform fee` |

The platform group has no fee and no payout; its money stays with the platform. All amounts are integer minor units and the groups always sum to the amount charged.

A vendor fee of `0` means zero. Today `0` falls back to the global fee; "use the global fee" becomes an unset value.

This replaces the two calculations that exist today (`vendors/split.ts` for Stripe and `vendors/provider-split.ts` for Paystack and Flutterwave), which disagree on shipping, tax and discounts.

### 5.1 What providers receive

- A provider that splits one charge (`capabilities.splits`) receives one allocation per vendor, as it does now, with the amount from the table.
- Stripe with one vendor in the cart keeps the destination charge, with the transfer amount set to the vendor's amount.
- Stripe with more than one seller in the cart needs separate charges and transfers, which core does not have yet. Until it does, a provider declares whether it can take a multi-seller cart, and where it cannot, the cart accepts lines from one seller only. The check is at add-to-cart, with a message and a "start a new cart" action, not an error at checkout.

### 5.2 On the order

`Order.sellerSplits` records the table above for each seller, with the provider account reference and, once known, the provider's transfer id. It is written when the order is created, for every provider. It replaces `Order.vendorSplits`, which is typed but never written. Reports, vendor statements and refunds read from it.

Each vendor is emailed their part of a new order: their lines, the ship-to address and what they will be paid.

### 5.3 Refunds

A refund comes out of the seller whose items are refunded. On a destination charge that is the transfer reversal in #210. On a multi-seller order the refund names the seller, and core reverses that seller's transfer and the matching share of the platform fee.

### 5.4 Tax

The split needs tax per seller.

- **Flat and table tax** are calculated by core per line, so they work for any number of sellers.
- **Stripe Tax** returns one total after payment. It is Stripe-only, and Stripe takes one seller per cart until step 6 of §10, so today the single vendor receives the whole tax amount and there is nothing to divide. How Stripe Tax is divided between sellers is decided as part of step 6.

## 6. Coupons

```ts
interface Coupon {
	/** Owner. Unset means the platform. */
	vendorId?: string;
}
```

- A **vendor coupon** discounts only that vendor's lines, and free shipping on it covers only that vendor's shipping. The vendor bears it; the platform fee falls with it, by rule 2.
- A **platform coupon** (no owner) discounts only the platform's own lines once a store has vendors.
- A coupon never moves money between sellers. Promotions the platform funds across vendors are left to an extension.
- The operator sets no limits on a vendor coupon. It can only reduce that vendor's own payout, so the amount and the rules are the vendor's choice.

**Behaviour change.** On a store with vendors, today's store-wide coupons stop discounting vendor products. Operators who want a vendor's products discounted create a coupon owned by that vendor.

## 7. How a vendor manages this

There is still no vendor login. Instead:

- The operator can send a vendor a link to a settings page. The link carries a signed, expiring token for that vendor, built like the download and cart-restore tokens.
- On that page a vendor can choose their payout country and start payout onboarding (before an account exists), edit their shipping rules, and create and end their own coupons.
- Every change is validated on the server against the vendor in the token. The page can change nothing else and reads no other vendor's data.
- The operator can make the same changes on the Vendors page.

A full vendor portal (orders, products, statements) is separate work.

## 8. Admin

- **Vendors page**: payout country, ready-to-sell state with the reason when not ready, shipping rules, suspend and unsuspend, "send settings link".
- **Settings**: `vendorPayoutCountries`, and the confirmation in §3.3 when a provider change would stop vendors being ready.
- **Coupons**: an owner field, Admin-only.
- **Order detail**: the per-seller table from §5.2 for every provider.

Payout country, payout accounts, suspension and coupon ownership stay Admin-only, like the existing vendor payout routes.

## 9. Not in this spec

Left to extensions or later work: shipping rates by quantity, weight or class; several methods per vendor; live carrier rates; platform-funded promotions; a vendor portal with login; vendor tax registrations and invoices; disputes.

## 10. Build order

Each step ships on its own.

1. `payoutCountries` on the provider contract, `Vendor.payoutCountry`, the ready-to-sell check at add-to-cart and checkout, and suspend.
2. Vendor shipping rules, per-seller shipping in cart totals, the checkout rows and the "does not ship" refusal.
3. One split calculation for every provider, `Order.sellerSplits`, the fee on the discounted price, and the one-seller cart rule where the provider cannot take a multi-seller cart.
4. Coupon owner.
5. The vendor settings link and the new-order email to vendors.
6. Stripe multi-seller carts with separate charges and transfers, and per-seller refunds.

## 11. Open questions

Settled on review and written into the sections above: the country list comes from the provider (§3.1); shipping has one fee per currency the vendor adds (§4.1); Settings warns before a provider change that would stop vendors selling (§3.3); vendor coupons have no operator limits (§6).

Still open:

1. **Stripe and vendors outside the platform's region.** Stripe restricts paying connected accounts in a different region from the platform. The list Stripe returns may include countries a given platform cannot pay with a destination charge. Step 1 has to establish what Stripe reports for the platform account and whether the operator setting in §3.1 is needed to correct it.
2. **Stripe Tax with several sellers.** Not needed until step 6 (§5.4).
