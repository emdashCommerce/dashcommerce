# @dashcommerce/mailer

## 0.4.0

### Minor Changes

- [#203](https://github.com/emdashCommerce/dashcommerce/pull/203) [`0053fbf`](https://github.com/emdashCommerce/dashcommerce/commit/0053fbfb0f0cf8c6a87f5e3390922752cc33c928) Thanks [@cavewebs](https://github.com/cavewebs)! - Register DashCommerce Mailer as EmDash's exclusive `email:deliver` transport (`hooks.email-transport:register`) so Settings > Email lists `dashcommerce-mailer` and auth mail uses the store's configured provider. The Mailer admin page shows configured/not status and links to Settings > Email. Existing store sends and encrypted secrets are unchanged.

## 0.3.1

### Patch Changes

- [#198](https://github.com/emdashCommerce/dashcommerce/pull/198) [`9b0ee3d`](https://github.com/emdashCommerce/dashcommerce/commit/9b0ee3d9bf934656900196af2881d0b4afa7be7f) Thanks [@cavewebs](https://github.com/cavewebs)! - Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.9.0` so stores on EmDash 1.8.x pass peer checks. Keep the 0.37 line. Cap below 1.9 so the next untested EmDash minor is still rejected.

## 0.3.0

### Minor Changes

- [#183](https://github.com/emdashCommerce/dashcommerce/pull/183) [`c80a76a`](https://github.com/emdashCommerce/dashcommerce/commit/c80a76a5c52de2cfbff5601580e8400645f66427) Thanks [@cavewebs](https://github.com/cavewebs)! - Mailer and Newsletter now ship EmDash 1.7.1 plugins with admin settings UIs. Store owners can pick a provider, save encrypted credentials (Web Crypto AES-GCM), send a test email or test the newsletter connection, and fall back to env vars. The starter registers both plugins so the Mailer and Newsletter tabs appear on a fresh store. `@dashcommerce/core` is unchanged.
