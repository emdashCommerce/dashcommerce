---
"@dashcommerce/core": patch
"@dashcommerce/starter": patch
---

Support EmDash 1.7.0 and 1.7.1. Ship `patches/emdash@1.7.0.patch` and `patches/emdash@1.7.1.patch` (same request-body clone and raw Response passthrough as 1.6.0, retargeted at each release's hashed dist files). Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.8.0` so create-emdash 1.7 installs pass peer checks. Keep the 0.37 line. Cap below 1.8 so the next untested EmDash minor is still rejected. Point the starter at `emdash` / `@emdash-cms/cloudflare` ^1.7.1 and refresh its migrations snapshot through `100_options_prefix_index`.
