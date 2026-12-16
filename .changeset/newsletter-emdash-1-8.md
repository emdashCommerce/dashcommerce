---
"@dashcommerce/newsletter": patch
---

Widen the EmDash peer range to `>=0.37.0 <0.38.0 || >=1.1.0 <1.9.0` so stores on EmDash 1.8.x pass peer checks. Keep the 0.37 line. Cap below 1.9 so the next untested EmDash minor is still rejected.
