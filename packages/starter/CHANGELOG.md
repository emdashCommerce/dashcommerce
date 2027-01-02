# @dashcommerce/starter

## 0.4.9

### Patch Changes

- Updated dependencies [[`62c9f7d`](https://github.com/emdashCommerce/dashcommerce/commit/62c9f7dd36db8a34d4f7891bfd5e1ae0c3ca0547)]:
  - @dashcommerce/core@0.13.3

## 0.4.8

### Patch Changes

- Updated dependencies [[`77a9d86`](https://github.com/emdashCommerce/dashcommerce/commit/77a9d866f33ba9d3de3cef26cb547cbf480c6df9)]:
  - @dashcommerce/core@0.13.2

## 0.4.7

### Patch Changes

- Updated dependencies [[`40928b0`](https://github.com/emdashCommerce/dashcommerce/commit/40928b0c5b89c67bb781d6680132e1556ba80092), [`df865fc`](https://github.com/emdashCommerce/dashcommerce/commit/df865fcddd12410aba138b6c407fe6d873d01935), [`ea2c031`](https://github.com/emdashCommerce/dashcommerce/commit/ea2c0313ea3daaf01a1467a9545f612c0054415f)]:
  - @dashcommerce/core@0.13.1

## 0.4.6

### Patch Changes

- Updated dependencies [[`c506255`](https://github.com/emdashCommerce/dashcommerce/commit/c506255826b130a7cd84625321d35d805df316c4), [`421d6f3`](https://github.com/emdashCommerce/dashcommerce/commit/421d6f3e025dd17bae3e952771e3b5c6b3d0d5cb)]:
  - @dashcommerce/core@0.13.0

## 0.4.5

### Patch Changes

- Updated dependencies [[`7811d80`](https://github.com/emdashCommerce/dashcommerce/commit/7811d80181a838e072ca38021fe6328b4e2aca9b), [`439d4fb`](https://github.com/emdashCommerce/dashcommerce/commit/439d4fbce660fddb2741bdc528b5c4785d697424), [`a5369b4`](https://github.com/emdashCommerce/dashcommerce/commit/a5369b46244ceb2e8acee5e608d58991134db828)]:
  - @dashcommerce/core@0.12.2

## 0.4.4

### Patch Changes

- [#256](https://github.com/emdashCommerce/dashcommerce/pull/256) [`559c6ab`](https://github.com/emdashCommerce/dashcommerce/commit/559c6ab333628e095b0a4992c38a93e312810de5) Thanks [@moset15](https://github.com/moset15)! - The storefront header fits on phones and tablets when the cart has items.

  - Core's cart button stays on one line ("Cart (2)" no longer wraps into a tall pill), and at 480px and below it shows a cart icon and the count instead of the word. The button keeps its "Cart" label for screen readers. New classes: `dc-cart-trigger__icon`, `dc-cart-trigger__label`, `dc-cart-trigger__count`.
  - Core's currency picker hides its "Empty your cart to change currency." hint visually at 600px and below, where a header row has no room for it. The hint stays in the page for screen readers (the select's `aria-describedby` still points at it), and the select's title carries the same words.
  - The starter header hid the picker's label with a class the picker no longer renders, so "CURRENCY" overlapped the announcement bar on phones. It now hides `dc-currency-switcher__label`, and below 1100px it keeps the hint for screen readers only, so the cart is never pushed off-screen. The menu button and the header actions no longer shrink, and on phones a long shop name ends in an ellipsis instead.

- [#253](https://github.com/emdashCommerce/dashcommerce/pull/253) [`ec9c09b`](https://github.com/emdashCommerce/dashcommerce/commit/ec9c09bacaf9ffdcf850c2b3d02d0df8a890cc76) Thanks [@moset15](https://github.com/moset15)! - Listing cards now show their sold-out badge when a tracked product's live stock runs out, not only when its `stock_status` field says so: "Sold out" on the starter's cards, and the core `ProductCard`'s existing "Out of stock". Live stock is kept by the plugin and nothing updates that field, so a product could sell out and still look available until the shopper opened it.

  - **Cards.** `ProductCard` and the starter's home, shop, category and tag cards render their sold-out badge hidden for tracked products. After the page loads, a small script (`LiveSoldOut`, no React) asks `GET /stock` about them once, 50 ids a request, and reveals the badge for each tracked product with nothing left; a product with variants needs every active variant at 0, and one active variant that doesn't track stock keeps it in stock. `ProductCard` keeps the hidden badge's space, so revealing it doesn't shift the grid. Pages with no tracked products send no request.
  - **Only adds.** A badge set through `stock_status` stays. Untracked products, products that allow backorders, and failed requests leave cards as the field says. The starter's sandboxed edition has no `/stock` route, so its cards don't opt in.
  - **`GET /stock`** adds `untrackedVariants`, the number of active variants that don't track stock, when there are any. `variants` is unchanged, so add-to-cart and the admin Live stock panel read it as before.
  - **Your own cards** can opt in with `stockCardId` and `<LiveSoldOut />` from `@dashcommerce/core/astro`.

- Updated dependencies [[`9a9d88c`](https://github.com/emdashCommerce/dashcommerce/commit/9a9d88c68feeb7eae88a1c79fb2fd97bbd6f7245), [`7eecfd9`](https://github.com/emdashCommerce/dashcommerce/commit/7eecfd964251d2d373a90f292e94ebca82ef408c), [`559c6ab`](https://github.com/emdashCommerce/dashcommerce/commit/559c6ab333628e095b0a4992c38a93e312810de5), [`b6a6c7a`](https://github.com/emdashCommerce/dashcommerce/commit/b6a6c7aa2e63a21eab12e6a5fcb34c2c0aed8d57), [`30b1955`](https://github.com/emdashCommerce/dashcommerce/commit/30b19552f34b3960a12e65f2289bc49f38b39159), [`ec9c09b`](https://github.com/emdashCommerce/dashcommerce/commit/ec9c09bacaf9ffdcf850c2b3d02d0df8a890cc76), [`4a3dddf`](https://github.com/emdashCommerce/dashcommerce/commit/4a3dddfb5acfb8fa650adb823e5140fe1ae3ee16)]:
  - @dashcommerce/core@0.12.1

## 0.4.3

### Patch Changes

- [#261](https://github.com/emdashCommerce/dashcommerce/pull/261) [`95efb5e`](https://github.com/emdashCommerce/dashcommerce/commit/95efb5e12d33e933c993ff9ac9758d8a19b7de5f) Thanks [@cavewebs](https://github.com/cavewebs)! - Product page: fetch variants from the configured store address instead of the request's Host header, and don't follow redirects.

## 0.4.2

### Patch Changes

- [#246](https://github.com/emdashCommerce/dashcommerce/pull/246) [`eae36e0`](https://github.com/emdashCommerce/dashcommerce/commit/eae36e0e6e37efb765d49a3a3b6ec54df92ad927) Thanks [@moset15](https://github.com/moset15)! - The embedded (Stripe Elements) checkout asks for the county and area from lists, as hosted checkout does, wherever shipping zones name them. Each choice re-quotes shipping, so the order summary shows the options for that place before the shopper continues. A chosen area is the town, as on hosted checkout. Countries with no named regions keep the free-text box. A returning or signed-in shopper's saved county and area are selected for them. The lists are in a new `@dashcommerce/core/astro/location-picker` module that takes the page's storefront text. The admin's "Ship to" line now names the region ("Nairobi City", not "30").

- [#246](https://github.com/emdashCommerce/dashcommerce/pull/246) [`6670378`](https://github.com/emdashCommerce/dashcommerce/commit/6670378bf3be8f168094bba02b68c49e8ecead32) Thanks [@moset15](https://github.com/moset15)! - The embedded checkout restores a returning or signed-in shopper's saved country, for shipping and billing. It always opened on the shop's own country before, because the prefill skipped any field that already had a value.

- [#250](https://github.com/emdashCommerce/dashcommerce/pull/250) [`b9120c1`](https://github.com/emdashCommerce/dashcommerce/commit/b9120c10f3b2a70f9078ba4c73a61a67435b6b8a) Thanks [@moset15](https://github.com/moset15)! - The Stripe card form now charges the total the shopper sees. It starts without a PaymentIntent and follows the cart, so a delivery option, location or coupon chosen at checkout changes the amount; the intent is made when Pay is pressed. `checkout/create-intent` takes an optional `expectedTotal` and answers 409 `cart_totals_changed` when the re-priced total differs, so the shopper is never charged an amount they didn't see. A shopper now holds stock once: pressing Pay again replaces their earlier hold, and their own hold no longer counts against them. The starter shows the coupon box on the Stripe form again.

- [#238](https://github.com/emdashCommerce/dashcommerce/pull/238) [`3d576f7`](https://github.com/emdashCommerce/dashcommerce/commit/3d576f7aa4568dd1b070ce49db4499378e47a2ea) Thanks [@moset15](https://github.com/moset15)! - Prices in zero-decimal currencies (UGX, RWF, XAF, XOF, JPY…) and three-decimal ones (KWD, BHD…) now show their real value on the storefront, in the starter's shop pages and product structured data, and in the admin. They used to be divided by 100, so UGX 5,000 showed as UGX 50. The coupon form now saves a fixed amount in the currency's own unit; existing fixed coupons in those currencies now show the amount they were stored with, so check it is the amount you meant.

- Updated dependencies [[`9a4ce58`](https://github.com/emdashCommerce/dashcommerce/commit/9a4ce58ebdcdbeee34e58bdf131687a5e7263c4f), [`6b9c19b`](https://github.com/emdashCommerce/dashcommerce/commit/6b9c19b1916eb9c83bd2b57756b6c490904d8ba3), [`f1989f0`](https://github.com/emdashCommerce/dashcommerce/commit/f1989f09ac49cb788bbcf36caec0059b116b1f64), [`07821dd`](https://github.com/emdashCommerce/dashcommerce/commit/07821dd6261cf3ec509310e7181472b91a6fd5d7), [`eae36e0`](https://github.com/emdashCommerce/dashcommerce/commit/eae36e0e6e37efb765d49a3a3b6ec54df92ad927), [`9b318c5`](https://github.com/emdashCommerce/dashcommerce/commit/9b318c5e57c9d20f7b5fd69c455eafe2e51d3e48), [`1963a01`](https://github.com/emdashCommerce/dashcommerce/commit/1963a014958c583c98939ddaf0a69dbd1ef0c93d), [`c187cc4`](https://github.com/emdashCommerce/dashcommerce/commit/c187cc427bc0fd7c4f99914d7c988ebec02df420), [`448de9c`](https://github.com/emdashCommerce/dashcommerce/commit/448de9c50febe9493f20f274b578e6566dbe3a00), [`ee8e80a`](https://github.com/emdashCommerce/dashcommerce/commit/ee8e80a2cd9d8708bc8bd958dd2b44eea280ec3a), [`2c8091d`](https://github.com/emdashCommerce/dashcommerce/commit/2c8091da1cfd5ce6e63460c4e0bde976b4f0a892), [`efbfb17`](https://github.com/emdashCommerce/dashcommerce/commit/efbfb171d648fcc793ad6d232930cc4d8fb9f4b5), [`7d989af`](https://github.com/emdashCommerce/dashcommerce/commit/7d989afd5f0e7ccc9c1f4ca706b10eed51fb531c), [`b72a60b`](https://github.com/emdashCommerce/dashcommerce/commit/b72a60bf7cf335731559c2015645fa743a116f10), [`1e72bb4`](https://github.com/emdashCommerce/dashcommerce/commit/1e72bb4c5a48b4b9783b10e46f8824e5c2e5fa1f), [`2be47f5`](https://github.com/emdashCommerce/dashcommerce/commit/2be47f51104d0ae82550591a1fcaa7d7199f2f9d), [`7b7254f`](https://github.com/emdashCommerce/dashcommerce/commit/7b7254f03a913527511bd68dfd9e175edd151b07), [`b9120c1`](https://github.com/emdashCommerce/dashcommerce/commit/b9120c10f3b2a70f9078ba4c73a61a67435b6b8a), [`fc3b165`](https://github.com/emdashCommerce/dashcommerce/commit/fc3b1654bd83b27d38df4e727a3b3b2e8c3958f0), [`66c0be4`](https://github.com/emdashCommerce/dashcommerce/commit/66c0be4b8d3e398e2c46c1336a44d473bba7d702), [`44b1f28`](https://github.com/emdashCommerce/dashcommerce/commit/44b1f28ac0db0435ac5a2bd4bf27f285ff41b9d0), [`6862a8c`](https://github.com/emdashCommerce/dashcommerce/commit/6862a8c765e71b3b776e089e0ca9fcb434a0d984), [`400e35c`](https://github.com/emdashCommerce/dashcommerce/commit/400e35c21826f01d830eaaf330df0e0a02ebc256), [`3d576f7`](https://github.com/emdashCommerce/dashcommerce/commit/3d576f7aa4568dd1b070ce49db4499378e47a2ea), [`992dfae`](https://github.com/emdashCommerce/dashcommerce/commit/992dfaeb5da06b73244372d1f9e097e0a2a9a951), [`af06936`](https://github.com/emdashCommerce/dashcommerce/commit/af069364e63f77f931a5bc45854e50559dda3976)]:
  - @dashcommerce/core@0.12.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`537b145`](https://github.com/emdashCommerce/dashcommerce/commit/537b145f3fa3259d0087ede3c5c5bdcd76bd0225)]:
  - @dashcommerce/core@0.11.0

## 0.4.0

### Minor Changes

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`de230f7`](https://github.com/emdashCommerce/dashcommerce/commit/de230f70bf07333cccb848c3a36d4ac74d47a441) Thanks [@cavewebs](https://github.com/cavewebs)! - Add a Storefront text admin screen and `t()` helper so merchants can change customer-facing chrome without editing templates. Existing shops keep the English defaults until they save overrides.

### Patch Changes

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`7a40b98`](https://github.com/emdashCommerce/dashcommerce/commit/7a40b98ce672418979a75990cd443c9888eaed65) Thanks [@cavewebs](https://github.com/cavewebs)! - Admin pages that stacked many sections now use tabs: **Vendors** (Vendors, Applications, Add a vendor), **Reports** (Revenue, Subscriptions, Top products, Top customers) and **Customize skin** (Schemes, Brand colours, Fonts). Settings, Appearance and Storefront text share the same tab bar, with arrow-key movement. Storefront text saves and discards one tab at a time and uses the full page width. Dropdowns draw their chevron clear of the border.

  EmDash 0.37 support is restored: the vendor-application limit and the download signing secret no longer call KV methods 0.37 lacks, and the sign-in pages use the configured site URL behind a proxy on EmDash before 1.8. The Lite plugin no longer bundles vendor code it does not use.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`fcbf25f`](https://github.com/emdashCommerce/dashcommerce/commit/fcbf25f799bb467578998207c52adc9d2f8a0bdd) Thanks [@cavewebs](https://github.com/cavewebs)! - Hero text panel in auto mode grows to 45rem (720px) before wrapping, beating built-in skin caps. The headline uses container-query units so the longest word fits; overflow-wrap is last resort. Editors can set panel style (card or none), width, and alignment per slide; skins target `data-hero-panel`, `data-hero-width` and `data-hero-align`.

- [#231](https://github.com/emdashCommerce/dashcommerce/pull/231) [`c125298`](https://github.com/emdashCommerce/dashcommerce/commit/c125298f74922ed85156294af15d970761090647) Thanks [@cavewebs](https://github.com/cavewebs)! - Add product variant admin CRUD, a public variants list, and a storefront picker so variable products (sizes, colours) can be bought.

  Merchants manage variants under **Variants**. The product page shows option selects, updates price/stock/image for the chosen combination, and sends `variantId` to the cart. Out-of-stock options are disabled. Existing simple products are unchanged.

- Updated dependencies [[`7a40b98`](https://github.com/emdashCommerce/dashcommerce/commit/7a40b98ce672418979a75990cd443c9888eaed65), [`d58979f`](https://github.com/emdashCommerce/dashcommerce/commit/d58979f2736b275cfc11200960e3e387a55f554e), [`36af4d0`](https://github.com/emdashCommerce/dashcommerce/commit/36af4d003573108c641dccd4abee3cff00b04368), [`4a5646c`](https://github.com/emdashCommerce/dashcommerce/commit/4a5646c1a4d8942b66e6e0a9c81be9d7a04eba73), [`10ecfe7`](https://github.com/emdashCommerce/dashcommerce/commit/10ecfe752b9e5070a0cb52fe07b44dbafafe6638), [`452a643`](https://github.com/emdashCommerce/dashcommerce/commit/452a643255eb7cde7a16874192f7f58e7597d741), [`f15db5d`](https://github.com/emdashCommerce/dashcommerce/commit/f15db5d6667e7fabd53447b8b79cdddfcb3489d6), [`0888d78`](https://github.com/emdashCommerce/dashcommerce/commit/0888d780c9e21c34c4caea199dab272421b07264), [`d968e71`](https://github.com/emdashCommerce/dashcommerce/commit/d968e71a79c8b71e9f8fc3aad363d7302b69b5e9), [`de230f7`](https://github.com/emdashCommerce/dashcommerce/commit/de230f70bf07333cccb848c3a36d4ac74d47a441), [`52609d1`](https://github.com/emdashCommerce/dashcommerce/commit/52609d1f855002a650eed70a8ff768e5c5e5e5ad), [`d62c3dc`](https://github.com/emdashCommerce/dashcommerce/commit/d62c3dcf3cddd2b199470b90f8d9d7b63924703e), [`c125298`](https://github.com/emdashCommerce/dashcommerce/commit/c125298f74922ed85156294af15d970761090647), [`839e9d7`](https://github.com/emdashCommerce/dashcommerce/commit/839e9d79cf6ea194f8e476c0fd11c5656e0b01e0), [`5f5f016`](https://github.com/emdashCommerce/dashcommerce/commit/5f5f0168285ee336bf24d284c22beda0f0a6e8b0), [`4cfc44b`](https://github.com/emdashCommerce/dashcommerce/commit/4cfc44b43abf2524c07ddf3ccddb3ca8f0a825d7), [`88f3cfc`](https://github.com/emdashCommerce/dashcommerce/commit/88f3cfc0609340e812accc7e470f7b2b12702fc1), [`0c126b4`](https://github.com/emdashCommerce/dashcommerce/commit/0c126b4d4921a285aed68ee2cffcd9003e72a5f4), [`a304c7d`](https://github.com/emdashCommerce/dashcommerce/commit/a304c7dd571f047f214a205b65e0e0b48228b6dc), [`d47c566`](https://github.com/emdashCommerce/dashcommerce/commit/d47c566d511467a69e50d89d9d918f4b6ed42015), [`87fe80e`](https://github.com/emdashCommerce/dashcommerce/commit/87fe80e54aaf8a1af6c203012c540ec31b2da26d)]:
  - @dashcommerce/core@0.10.0

## 0.3.18

### Patch Changes

- Updated dependencies [[`ec3dfbb`](https://github.com/emdashCommerce/dashcommerce/commit/ec3dfbb0a0e1d39285663a3eafc73f9b27a28d06), [`0053fbf`](https://github.com/emdashCommerce/dashcommerce/commit/0053fbfb0f0cf8c6a87f5e3390922752cc33c928)]:
  - @dashcommerce/core@0.9.1
  - @dashcommerce/mailer@0.4.0

## 0.3.17

### Patch Changes

- Updated dependencies [[`cfa2620`](https://github.com/emdashCommerce/dashcommerce/commit/cfa2620a810609938860fcee11f3dd266c04522c), [`9700a5a`](https://github.com/emdashCommerce/dashcommerce/commit/9700a5a4677d54a5127469cb092cd66fd14e2789), [`9b0ee3d`](https://github.com/emdashCommerce/dashcommerce/commit/9b0ee3d9bf934656900196af2881d0b4afa7be7f), [`0d2ea10`](https://github.com/emdashCommerce/dashcommerce/commit/0d2ea10ced76b9b0495770d25ff76070350ed14c), [`01c0e2e`](https://github.com/emdashCommerce/dashcommerce/commit/01c0e2e7406bd09f93f4566001802542dbc533bc), [`3bbe9ab`](https://github.com/emdashCommerce/dashcommerce/commit/3bbe9ab2aad94f17bbecdb75ce9b905825dc713a)]:
  - @dashcommerce/core@0.9.0
  - @dashcommerce/mailer@0.3.1
  - @dashcommerce/newsletter@0.3.1

## 0.3.16

### Patch Changes

- [#194](https://github.com/emdashCommerce/dashcommerce/pull/194) [`fcea0bd`](https://github.com/emdashCommerce/dashcommerce/commit/fcea0bd4ef8e968c4b588b7b414e57720336b096) Thanks [@cavewebs](https://github.com/cavewebs)! - The starter applies the store's skin: `<html data-skin>` and `color-scheme` follow the active skin, and its fonts and stylesheet load after the default theme. The canonical URL never includes a `?skin=` preview parameter, and preview pages get `noindex`. With no skin active the default theme is unchanged.

- [#192](https://github.com/emdashCommerce/dashcommerce/pull/192) [`618c31e`](https://github.com/emdashCommerce/dashcommerce/commit/618c31eb6953bb8ca705797ba01583d981411656) Thanks [@cavewebs](https://github.com/cavewebs)! - Get the starter ready for skins.

  - Hero slides have a **Layout** field: Auto (full width with an image or video, side by side otherwise), Full width (text over the background) or Side by side (text left, the slide's own image or video in a panel right; the featured product when there's no media). Existing stores get the field on the next `bun run seed`; until then every slide behaves as Auto, which matches the old behaviour.
  - Product, category, tag, related and featured image boxes render drawn placeholder art when a product has no photo; it stays hidden in the default theme and a skin shows it.
  - The hero slider no longer auto-advances for visitors who prefer reduced motion; dots and arrow keys still work.

- Updated dependencies [[`519bd2e`](https://github.com/emdashCommerce/dashcommerce/commit/519bd2eebe292449db6229d365db46c7f7b43de8), [`fcea0bd`](https://github.com/emdashCommerce/dashcommerce/commit/fcea0bd4ef8e968c4b588b7b414e57720336b096)]:
  - @dashcommerce/core@0.8.0

## 0.3.15

### Patch Changes

- [#176](https://github.com/emdashCommerce/dashcommerce/pull/176) [`0359ffb`](https://github.com/emdashCommerce/dashcommerce/commit/0359ffb53fc50bfda3c950d6a8e08d7eb0bcf519) Thanks [@cavewebs](https://github.com/cavewebs)! - Fix Postgres jsonb plugin-storage reads that crashed with `JSON.parse("[object Object]")`, and replace checkout country text fields with ISO country dropdowns.

- [#183](https://github.com/emdashCommerce/dashcommerce/pull/183) [`c80a76a`](https://github.com/emdashCommerce/dashcommerce/commit/c80a76a5c52de2cfbff5601580e8400645f66427) Thanks [@cavewebs](https://github.com/cavewebs)! - Mailer and Newsletter now ship EmDash 1.7.1 plugins with admin settings UIs. Store owners can pick a provider, save encrypted credentials (Web Crypto AES-GCM), send a test email or test the newsletter connection, and fall back to env vars. The starter registers both plugins so the Mailer and Newsletter tabs appear on a fresh store. `@dashcommerce/core` is unchanged.

- [#175](https://github.com/emdashCommerce/dashcommerce/pull/175) [`b2c6507`](https://github.com/emdashCommerce/dashcommerce/commit/b2c6507b4759dfa3db38932dd809576292e04433) Thanks [@cavewebs](https://github.com/cavewebs)! - Render product `description` as Portable Text on `/shop/[slug]` (JSON-LD and meta description use the flattened text). Split category copy on blank lines into separate paragraphs.

- [#180](https://github.com/emdashCommerce/dashcommerce/pull/180) [`7c02712`](https://github.com/emdashCommerce/dashcommerce/commit/7c0271204bc02b5600070340d6131f86670f6782) Thanks [@cavewebs](https://github.com/cavewebs)! - The starter now defines `--ember-bg` and `--success-bg`, the tinted backgrounds core's cart drawer, coupon box, order summary and review form use behind error and success messages. They previously fell back to fixed reds and greens.

- Updated dependencies [[`be4c4ab`](https://github.com/emdashCommerce/dashcommerce/commit/be4c4ab6f425c0fe972c657e5139db1e45ac104e), [`0359ffb`](https://github.com/emdashCommerce/dashcommerce/commit/0359ffb53fc50bfda3c950d6a8e08d7eb0bcf519), [`c80a76a`](https://github.com/emdashCommerce/dashcommerce/commit/c80a76a5c52de2cfbff5601580e8400645f66427), [`66e5aff`](https://github.com/emdashCommerce/dashcommerce/commit/66e5aff0253f053a27a8e0a0cb686647b765dd37), [`21a5ee9`](https://github.com/emdashCommerce/dashcommerce/commit/21a5ee98bef9d7c24f4bc39888279201c8ea9c94)]:
  - @dashcommerce/core@0.7.0
  - @dashcommerce/mailer@0.3.0
  - @dashcommerce/newsletter@0.3.0

## 0.3.14

### Patch Changes

- [#133](https://github.com/emdashCommerce/dashcommerce/pull/133) [`88e28ba`](https://github.com/emdashCommerce/dashcommerce/commit/88e28baa5647007160ea53d753eda012a88413bb) Thanks [@moset15](https://github.com/moset15)! - Add the coupon box to the checkout order summary. Until now a code could only be entered on `/cart`, so a shopper who went from the cart drawer straight to checkout never saw one. The cart page and `CheckoutSidebarIsland` now share one `CouponBox` island, which uses the existing `cart/coupon` and `cart/coupon/remove` routes; applying or removing a code refreshes the summary totals. The cart drawer is unchanged.

  `CheckoutSidebar` takes a `couponEntry` prop (default `true`). The starter turns it off when its embedded Stripe Elements form is on the page: that form sets up the payment before the customer presses Pay, so a code applied afterwards would show as a discount without being charged. Hosted and on-page checkouts through `HostedCheckoutForm` (Stripe Checkout, Paystack and other providers) fix the amount when Pay is pressed and keep the box.

- [#161](https://github.com/emdashCommerce/dashcommerce/pull/161) [`6bdb59d`](https://github.com/emdashCommerce/dashcommerce/commit/6bdb59d0cf5bca19cce14487fd41639bd93c1a2e) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 1.7.0 and 1.7.1. Ship `patches/emdash@1.7.0.patch` and `patches/emdash@1.7.1.patch` (same request-body clone and raw Response passthrough as 1.6.0, retargeted at each release's hashed dist files). Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.8.0` so create-emdash 1.7 installs pass peer checks. Keep the 0.37 line. Cap below 1.8 so the next untested EmDash minor is still rejected. Point the starter at `emdash` / `@emdash-cms/cloudflare` ^1.7.1 and refresh its migrations snapshot through `100_options_prefix_index`.

- [#74](https://github.com/emdashCommerce/dashcommerce/pull/74) [`6d2f8cb`](https://github.com/emdashCommerce/dashcommerce/commit/6d2f8cbaceb7d38c228dca46e037f260e7195b9c) Thanks [@cavewebs](https://github.com/cavewebs)! - Sandboxed edition: the cart shows a coupon field and a discount line, from the DashCommerce Lite storefront kit (`applyCoupon`, `removeCoupon`).

- [#140](https://github.com/emdashCommerce/dashcommerce/pull/140) [`3adf1ab`](https://github.com/emdashCommerce/dashcommerce/commit/3adf1abdcb00bb55b9475f5f9d11f756e7b49a05) Thanks [@moset15](https://github.com/moset15)! - Make the postcode optional at checkout. Shipping zones match on country and region only, and many addresses have no postcode, but `cart/shipping-location` answered 400 without one and `checkout/create-session` refused a ship-to address without one. Both now need only the country; a postcode that is given is still stored, for tax rates that match on postcode prefixes. The postcode field in `HostedCheckoutForm` and the shipping and billing postcode fields in the starter's embedded checkout form are marked optional, and the billing postcode is no longer required when billing differs from shipping. With no postcode, table tax now skips rates limited to a postcode instead of applying all of them.

- [#132](https://github.com/emdashCommerce/dashcommerce/pull/132) [`bebb752`](https://github.com/emdashCommerce/dashcommerce/commit/bebb752d2d15b4595777e9b0759d6256d4e60fb3) Thanks [@moset15](https://github.com/moset15)! - Show the shipping options once on hosted checkout. The order summary listed them as radio buttons while `HostedCheckoutForm` also asked for a choice in its shipping step. `CheckoutSidebar` and `CheckoutSidebarIsland` take a new `shippingPicker` prop (default `true`, so existing pages are unchanged). With `shippingPicker={false}`, the summary doesn't list or fetch the options and shows the chosen one in its totals, for example "Shipping · Standard delivery", with "Free" for a zero-priced option. The starter turns the picker off for the hosted form and keeps it for the embedded Stripe form, which has no shipping step of its own.

- [#135](https://github.com/emdashCommerce/dashcommerce/pull/135) [`88edc95`](https://github.com/emdashCommerce/dashcommerce/commit/88edc95ddb46eff3b194d2f12618621a202efb23) Thanks [@moset15](https://github.com/moset15)! - Start checkout on the shop's own country. Checkout's country field always started on `US`. A new optional `storeCountry` setting (Settings → Store → Shop country, an ISO 3166-1 alpha-2 code) says where the shop is based, and `HostedCheckoutForm` takes a matching `defaultCountry` prop for the ship-to country and a digital order's country. The starter passes the setting to the hosted form and to its embedded Stripe form. Customers can still change the country. Without the setting nothing changes: the ship-to country starts on `US` and a digital order's country starts empty.

- [#154](https://github.com/emdashCommerce/dashcommerce/pull/154) [`35c76c6`](https://github.com/emdashCommerce/dashcommerce/commit/35c76c628039e3f6b80ecebfcf653b4c1f2727c4) Thanks [@moset15](https://github.com/moset15)! - Storefront prices follow the shopper's currency. Before, a shopper who switched to KES saw KES in the cart but USD on the home, shop, category, tag and product pages, and a first visit showed each product's first listed price (often USD) while the currency picker said KES.

  - Cart responses set a `dashcommerce_currency` cookie with the cart's currency.
  - New `shopperCurrency(Astro.cookies)` in `@dashcommerce/core/astro` returns the cart's currency, or the shop's default currency (the one a new cart starts in) before there is a cart. `storefrontCurrency(Astro.cookies)` reads the cookie alone; a malformed cookie counts as unset.
  - The starter's pages pass it to core's product components and their own price labels. `<ProductGrid>`, `<ProductDetails>` and the product grid and embed blocks use it when no `currency` prop is passed; `<ProductCard>` follows the cart cookie. A product with no price in that currency shows "Not available in KES" (core's existing message) or no price on cards.
  - The product page's JSON-LD offer uses the same currency and amount the page shows, so search engines see the visible price.
  - Pages that read it vary by that cookie: a site that turns on page caching must cache per currency.

- [#157](https://github.com/emdashCommerce/dashcommerce/pull/157) [`8d3d247`](https://github.com/emdashCommerce/dashcommerce/commit/8d3d2476873d3710565442b5925c49f52093d299) Thanks [@moset15](https://github.com/moset15)! - The storefront currency picker says "Empty your cart to change currency." next to it while the cart has items, not only in a tooltip. The starter's demo copy no longer promises free shipping over $75 or names Stripe, since shipping comes from the shop's zones and the provider is the shop's choice.

- [#129](https://github.com/emdashCommerce/dashcommerce/pull/129) [`b3d6954`](https://github.com/emdashCommerce/dashcommerce/commit/b3d69546df1cf3a56c80f1a1f8868dd8c74ef0ba) Thanks [@moset15](https://github.com/moset15)! - Read a product's subscription settings whether they're written in snake_case (`interval_count`, `trial_days`, `stripe_price_id`) or camelCase. Checkout reads camelCase, so snake_case settings were dropped: a product set to bill every 3 months was billed monthly on Stripe (the count fell back to Stripe's default of 1), and a snake_case trial was ignored. The demo catalogue and starter seed, which used `interval_count`, now use camelCase.

- Updated dependencies [[`3bed333`](https://github.com/emdashCommerce/dashcommerce/commit/3bed333607ab2847c9a7d28f07783d569c80e11f), [`3920a8e`](https://github.com/emdashCommerce/dashcommerce/commit/3920a8e5826be169c8b1530f18101372925bb460), [`d9e24c7`](https://github.com/emdashCommerce/dashcommerce/commit/d9e24c79e5a4a84c2d25ef8f27a63e07362b5742), [`3b1e34f`](https://github.com/emdashCommerce/dashcommerce/commit/3b1e34f73beae85ab6b2cb263a0b1bf46d4a6b6b), [`8ef87f8`](https://github.com/emdashCommerce/dashcommerce/commit/8ef87f82153e7ec29d3b733a57ea025761f20397), [`fdb2c45`](https://github.com/emdashCommerce/dashcommerce/commit/fdb2c457c39f70cc165aa18e618125a8f184c0cd), [`394ffb2`](https://github.com/emdashCommerce/dashcommerce/commit/394ffb2899036e02c480fa0e1c29125d124f131a), [`88e28ba`](https://github.com/emdashCommerce/dashcommerce/commit/88e28baa5647007160ea53d753eda012a88413bb), [`b2985f3`](https://github.com/emdashCommerce/dashcommerce/commit/b2985f38bf46c763621aa52b0fc1f8ad8b6a9e31), [`7288769`](https://github.com/emdashCommerce/dashcommerce/commit/7288769948c3389edf1e3e5038f5a69dec3a7d66), [`6bdb59d`](https://github.com/emdashCommerce/dashcommerce/commit/6bdb59d0cf5bca19cce14487fd41639bd93c1a2e), [`f8a15c8`](https://github.com/emdashCommerce/dashcommerce/commit/f8a15c8fcd7359f51cf93fc033f5f580c2ad1bc0), [`64e4e22`](https://github.com/emdashCommerce/dashcommerce/commit/64e4e2253365d3a715d83b36bb51e9df365f1608), [`b6a0abd`](https://github.com/emdashCommerce/dashcommerce/commit/b6a0abdfe5cbd259a0b642dcfe851288b411fc0f), [`303ec4b`](https://github.com/emdashCommerce/dashcommerce/commit/303ec4ba11f8216ff4ae0a0dccabcd34f2903aae), [`15d6c94`](https://github.com/emdashCommerce/dashcommerce/commit/15d6c94f0d5367e122e239c662e7c8b1ba9377ca), [`3adf1ab`](https://github.com/emdashCommerce/dashcommerce/commit/3adf1abdcb00bb55b9475f5f9d11f756e7b49a05), [`cbdf79b`](https://github.com/emdashCommerce/dashcommerce/commit/cbdf79b333fc0e06081b84474ac9a4edbabe7679), [`cf018d0`](https://github.com/emdashCommerce/dashcommerce/commit/cf018d0bd5b28bb6db5390b34ba0aaa8d04413b3), [`e6095c1`](https://github.com/emdashCommerce/dashcommerce/commit/e6095c10bfd752b956a0663b39edcb34dea5f034), [`bf57f8a`](https://github.com/emdashCommerce/dashcommerce/commit/bf57f8a4f6924ed4fee80538c005b4934f0d7c0f), [`e92f5f7`](https://github.com/emdashCommerce/dashcommerce/commit/e92f5f7120d1e52d92c9cb730e05c1046a773b63), [`73e6fc6`](https://github.com/emdashCommerce/dashcommerce/commit/73e6fc6a4846480ba2f98968486f55b271fc208f), [`40e8dd0`](https://github.com/emdashCommerce/dashcommerce/commit/40e8dd0ea7a302c9afc9d9647ae5e2f0ac990d72), [`bebb752`](https://github.com/emdashCommerce/dashcommerce/commit/bebb752d2d15b4595777e9b0759d6256d4e60fb3), [`88edc95`](https://github.com/emdashCommerce/dashcommerce/commit/88edc95ddb46eff3b194d2f12618621a202efb23), [`4237ddd`](https://github.com/emdashCommerce/dashcommerce/commit/4237ddd7fafcba1738cd788e24d6477dced30f03), [`35c76c6`](https://github.com/emdashCommerce/dashcommerce/commit/35c76c628039e3f6b80ecebfcf653b4c1f2727c4), [`8d3d247`](https://github.com/emdashCommerce/dashcommerce/commit/8d3d2476873d3710565442b5925c49f52093d299), [`4f3ef49`](https://github.com/emdashCommerce/dashcommerce/commit/4f3ef491ae647822166427daa8ea8e78d9e448a8), [`5183bee`](https://github.com/emdashCommerce/dashcommerce/commit/5183beed49c1b23448fac67aba6835500955def4), [`7ec9bbe`](https://github.com/emdashCommerce/dashcommerce/commit/7ec9bbe3e3aa5dfc95312aa015c7a950655d6f8b), [`f8b9aea`](https://github.com/emdashCommerce/dashcommerce/commit/f8b9aea020a67a095a6a53c6f583f9a6f3bc7e3c), [`726f4ae`](https://github.com/emdashCommerce/dashcommerce/commit/726f4ae71e0e972e967c789d11457d855a5b016a), [`b3d6954`](https://github.com/emdashCommerce/dashcommerce/commit/b3d69546df1cf3a56c80f1a1f8868dd8c74ef0ba), [`916ec98`](https://github.com/emdashCommerce/dashcommerce/commit/916ec987cb628cc4fe72098623e672c7ab774a53), [`6deb777`](https://github.com/emdashCommerce/dashcommerce/commit/6deb777c547cefbd998f9a1c1b0c4f40e88141a8), [`39d44a6`](https://github.com/emdashCommerce/dashcommerce/commit/39d44a6bc71f21365152bed4d82a35f6abf36d24), [`bd7146d`](https://github.com/emdashCommerce/dashcommerce/commit/bd7146dbe5486f7283c6d673f28b578f8c3e1a9e), [`9bfbd61`](https://github.com/emdashCommerce/dashcommerce/commit/9bfbd611331ae01b70de7c73d2387bfea2a605c5)]:
  - @dashcommerce/core@0.6.0

## 0.3.13

### Patch Changes

- Updated dependencies [[`05f9d34`](https://github.com/emdashCommerce/dashcommerce/commit/05f9d34b55e8b8b33f6534202365a6100c5671a2), [`07f19e7`](https://github.com/emdashCommerce/dashcommerce/commit/07f19e7667a23f86e64ba51cd5b3f1dcf703aede), [`6f81f05`](https://github.com/emdashCommerce/dashcommerce/commit/6f81f05756a5dc97710b4dfc071a09925a4bc481), [`422fc82`](https://github.com/emdashCommerce/dashcommerce/commit/422fc821ff59adf8de5f6eb5da534d489d47950a), [`016dc31`](https://github.com/emdashCommerce/dashcommerce/commit/016dc31f571768086aa4e5978219a182a6155cc6)]:
  - @dashcommerce/core@0.5.0

## 0.3.12

### Patch Changes

- [#78](https://github.com/emdashCommerce/dashcommerce/pull/78) [`d3ea912`](https://github.com/emdashCommerce/dashcommerce/commit/d3ea912fe876832a9f71a217851e7718500a3576) Thanks [@moset15](https://github.com/moset15)! - Keep the cart drawer closed when the customer continues to payment on `/checkout`. Saving their details now sends a silent cart update, like the rest of checkout does, so the drawer no longer slides open over the payment form.

- [#83](https://github.com/emdashCommerce/dashcommerce/pull/83) [`b183450`](https://github.com/emdashCommerce/dashcommerce/commit/b183450d963a4daafc0377034772942321135b54) Thanks [@moset15](https://github.com/moset15)! - Checkout follows the active payment provider instead of assuming Stripe.

  - New provider flag `collectsCustomerDetails` (Stripe sets it). For providers whose page collects neither email nor address, `create-session` answers 409 `customer_details_required` until the cart has them, and `HostedCheckoutForm` asks for email, name, phone and address (country only for digital carts), saved through `cart/contact`.
  - `HostedCheckoutForm` names the provider on its button and shows readable errors when a route crashes (EmDash wraps those as `{ error: { code, message } }`), which used to show `[object Object]` for Stripe too.
  - `config-check` reports `paymentProvider`.
  - Starter: checks the active provider's keys, and the cart and announcement copy no longer name Stripe.

  Stripe stores see no change.

- [#90](https://github.com/emdashCommerce/dashcommerce/pull/90) [`014afff`](https://github.com/emdashCommerce/dashcommerce/commit/014afff43cb36c3fa7eadeb77e14008b2030326d) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 1.6.0. Ship `patches/emdash@1.6.0.patch` (same raw Response passthrough and request body clone fix as 1.5.0, retargeted at 1.6.0's hashed dist files `routes-BScyES_G.mjs` and `http-route-dispatch-Y8bwyixm.mjs`). Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.7.0` so create-emdash 1.6 installs pass peer checks. Cap below 1.7 so the next untested EmDash minor is still rejected. Point the starter at `emdash` / `@emdash-cms/cloudflare` ^1.6.0 and refresh its migrations snapshot through `098_user_last_login`.

- [#84](https://github.com/emdashCommerce/dashcommerce/pull/84) [`3e6be0e`](https://github.com/emdashCommerce/dashcommerce/commit/3e6be0e239aba720879ff036bd58501ee6762b5a) Thanks [@moset15](https://github.com/moset15)! - On-page ("embedded") checkout for any provider that offers it, not only Stripe.

  - Providers declare `checkoutStyles` (`hosted`, `on_page`); `initCheckout` receives `checkoutStyle` and may return an `on_page` result with `client` data for the provider's browser client. Stripe declares both, and its Elements flow is unchanged.
  - With `checkoutMode` embedded, `create-session` returns `{ kind: "on_page", client, returnUrl }` for a provider that supports it, and a 409 naming the provider for one that doesn't. Redirect results gain `kind: "redirect"`.
  - `HostedCheckoutForm` opens the provider's client from `window.DashCommerceCheckoutClients` (`OnPageCheckoutClient`). Its callbacks only move the customer; the order is still created only from the signed webhook.
  - Settings offers "How customers pay" (hosted or on your page) for a provider that supports both.

- [#79](https://github.com/emdashCommerce/dashcommerce/pull/79) [`c268d2a`](https://github.com/emdashCommerce/dashcommerce/commit/c268d2a8ac4090a89a079a38ff0f521d230841d5) Thanks [@moset15](https://github.com/moset15)! - Pre-bundle the Stripe packages in dev, so the first visit to `/checkout` no longer makes Vite re-optimise and reload. That reload left open admin tabs with two copies of React and an "Invalid hook call" crash.

- Updated dependencies [[`37ab841`](https://github.com/emdashCommerce/dashcommerce/commit/37ab841b29160be5a08a61e3d25e5a109e87603b), [`b183450`](https://github.com/emdashCommerce/dashcommerce/commit/b183450d963a4daafc0377034772942321135b54), [`014afff`](https://github.com/emdashCommerce/dashcommerce/commit/014afff43cb36c3fa7eadeb77e14008b2030326d), [`35d1319`](https://github.com/emdashCommerce/dashcommerce/commit/35d13194351b1c62dba751e120f2991669c6dfe5), [`3e6be0e`](https://github.com/emdashCommerce/dashcommerce/commit/3e6be0e239aba720879ff036bd58501ee6762b5a), [`1ab91de`](https://github.com/emdashCommerce/dashcommerce/commit/1ab91def69feb2709d6a0933bffeffe635ef2496), [`d134af0`](https://github.com/emdashCommerce/dashcommerce/commit/d134af02478a3b56ecdab7cfcabae8254bbff548)]:
  - @dashcommerce/core@0.4.0

## 0.3.11

### Patch Changes

- Updated dependencies [[`635d3eb`](https://github.com/emdashCommerce/dashcommerce/commit/635d3ebc46cb3260938cd1911dd8154fa4a759aa)]:
  - @dashcommerce/core@0.3.6

## 0.3.10

### Patch Changes

- [#70](https://github.com/emdashCommerce/dashcommerce/pull/70) [`00d81ad`](https://github.com/emdashCommerce/dashcommerce/commit/00d81add96f0a643b47396eba9dfc8134f46bfbe) Thanks [@cavewebs](https://github.com/cavewebs)! - Support EmDash 1.5.0. Ship `patches/emdash@1.5.0.patch` (same raw Response passthrough and request body clone fix as 1.4.0, retargeted at 1.5.0's hashed dist files `routes-QcHRiebw.mjs` and `http-route-dispatch-BsjkWBZF.mjs`). Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.6.0` so create-emdash 1.5 installs pass peer checks. Cap below 1.6 so the next untested EmDash minor is still rejected. Point the starter at `emdash` / `@emdash-cms/cloudflare` ^1.5.0, refresh its migrations snapshot, and type PortableText `value` for 1.5.0's stricter `emdash/ui` props.

- Updated dependencies [[`00d81ad`](https://github.com/emdashCommerce/dashcommerce/commit/00d81add96f0a643b47396eba9dfc8134f46bfbe), [`2577cbf`](https://github.com/emdashCommerce/dashcommerce/commit/2577cbf531cd81f551921a4bce6dcb6323d01fd9), [`f94864a`](https://github.com/emdashCommerce/dashcommerce/commit/f94864ab690680c14a37602a07960e0e96751b5a)]:
  - @dashcommerce/core@0.3.5

## 0.3.9

### Patch Changes

- Updated dependencies [[`32f4f57`](https://github.com/emdashCommerce/dashcommerce/commit/32f4f577535c7216b9e173066ee22058a671bea4)]:
  - @dashcommerce/core@0.3.4

## 0.3.8

### Patch Changes

- Updated dependencies [[`37b9afc`](https://github.com/emdashCommerce/dashcommerce/commit/37b9afcba62db4d34fb40660c954721d13fc7166)]:
  - @dashcommerce/core@0.3.3

## 0.3.7

### Patch Changes

- [#53](https://github.com/emdashCommerce/dashcommerce/pull/53) [`ff67d95`](https://github.com/emdashCommerce/dashcommerce/commit/ff67d95ea475abd35cfb2d96f47adfddd92fcbb0) Thanks [@cavewebs](https://github.com/cavewebs)! - Require EmDash 1.3.1 (`emdash` and `@emdash-cms/cloudflare` ^1.3.1) and document the commented `worker_loaders` binding that sandboxed plugins such as DashCommerce Lite need on Cloudflare (Workers Paid).

## 0.3.6

### Patch Changes

- Updated dependencies [[`cbd16cb`](https://github.com/emdashCommerce/dashcommerce/commit/cbd16cb3e48949340a49d14da2c65abc250fa975)]:
  - @dashcommerce/core@0.3.2

## 0.3.5

### Patch Changes

- Updated dependencies [[`7a156cb`](https://github.com/emdashCommerce/dashcommerce/commit/7a156cb3f7729bb85f676a9653ea6dc350f08e4f), [`4b1f2a1`](https://github.com/emdashCommerce/dashcommerce/commit/4b1f2a1fe967df89cdd90259ff03dd92d903bdfc), [`12fd4e5`](https://github.com/emdashCommerce/dashcommerce/commit/12fd4e5d4f03f9329ec4d6dc46b709f738d235aa)]:
  - @dashcommerce/core@0.3.1

## 0.3.4

### Patch Changes

- Updated dependencies [[`67c3c34`](https://github.com/emdashCommerce/dashcommerce/commit/67c3c3443d1fdb8890359137030cce17b5bebcfa)]:
  - @dashcommerce/core@0.3.0

## 0.3.3

### Patch Changes

- Updated dependencies [[`2b462ee`](https://github.com/emdashCommerce/dashcommerce/commit/2b462ee05cd09a1a94968fbd4589795aded8a8e9)]:
  - @dashcommerce/core@0.2.2

## 0.3.2

### Patch Changes

- Updated dependencies [[`55ca9fa`](https://github.com/emdashCommerce/dashcommerce/commit/55ca9fa5408619f717c92ff020e59ce04a49a4cd), [`bcdad21`](https://github.com/emdashCommerce/dashcommerce/commit/bcdad21b6519442c5f62bdf6b5382179f69d5570)]:
  - @dashcommerce/core@0.2.1

## 0.3.1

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

- Updated dependencies [[`ef8360b`](https://github.com/emdashCommerce/dashcommerce/commit/ef8360be32b6f99fd07cc3b0a47cb913c96e724c), [`b865dd7`](https://github.com/emdashCommerce/dashcommerce/commit/b865dd78bfb2b4d6805c7aa9526d85819da7a5ee)]:
  - @dashcommerce/core@0.2.0

## 0.3.0

### Minor Changes

- [#12](https://github.com/emdashCommerce/dashcommerce/pull/12) [`321e810`](https://github.com/emdashCommerce/dashcommerce/commit/321e810383dc784f9e8f0512dba55a309eae3336) Thanks [@cavewebs](https://github.com/cavewebs)! - Upgrade to emdash 0.6.0.

  - `@dashcommerce/core`: widen `emdash` peer range to `>=0.5.0 <0.7.0`. Bump the bundled devDeps (`emdash`, `@emdash-cms/admin`) to `^0.6.0` so the package builds against current types. No public API changes.
  - `@dashcommerce/starter`: bump `emdash` and `@emdash-cms/cloudflare` to `^0.6.0`. 0.6's [release fix for `syncSearchState` FTS-during-field-creation](https://github.com/emdash-cms/emdash/pull/595) eliminates the partial-DDL issue that was truncating collection schemas on Cloudflare D1 setup and throwing mid-seed on Postgres. Storefront surfaced zero typecheck errors on the upgrade — no porting required.

  Stripe webhook body-clone patch regenerated for 0.6 (`patches/emdash@0.6.0.patch`) since the upstream `request.clone().json()` fix still isn't in place.

### Patch Changes

- Updated dependencies [[`321e810`](https://github.com/emdashCommerce/dashcommerce/commit/321e810383dc784f9e8f0512dba55a309eae3336)]:
  - @dashcommerce/core@0.1.4
