---
"@dashcommerce/core": patch
---

Checkout fields fit narrow phones. The hosted checkout's two-field rows (country and postcode, first and last name) kept the inputs' default width, which pushed the form to about 412px and made a 360px screen scroll sideways. Inputs and selects now fill their column and can shrink below that width. The starter's on-page checkout gets the same rule.
