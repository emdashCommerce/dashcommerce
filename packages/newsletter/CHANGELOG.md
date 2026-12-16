# @dashcommerce/newsletter

## 0.3.1

### Patch Changes

- [#199](https://github.com/emdashCommerce/dashcommerce/pull/199) [`0d2ea10`](https://github.com/emdashCommerce/dashcommerce/commit/0d2ea10ced76b9b0495770d25ff76070350ed14c) Thanks [@cavewebs](https://github.com/cavewebs)! - Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.9.0` so stores on EmDash 1.8.x pass peer checks. Keep the 0.37 line. Cap below 1.9 so the next untested EmDash minor is still rejected.

## 0.3.0

### Minor Changes

- [#183](https://github.com/emdashCommerce/dashcommerce/pull/183) [`c80a76a`](https://github.com/emdashCommerce/dashcommerce/commit/c80a76a5c52de2cfbff5601580e8400645f66427) Thanks [@cavewebs](https://github.com/cavewebs)! - Mailer and Newsletter now ship EmDash 1.7.1 plugins with admin settings UIs. Store owners can pick a provider, save encrypted credentials (Web Crypto AES-GCM), send a test email or test the newsletter connection, and fall back to env vars. The starter registers both plugins so the Mailer and Newsletter tabs appear on a fresh store. `@dashcommerce/core` is unchanged.
