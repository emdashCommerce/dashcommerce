---
"@dashcommerce/core": minor
---

Name tax rows by their rate. The cart page, the checkout summary and the order receipt showed a single "Tax" row, so a rate's own name ("VAT") never reached the customer. They now show one row per tax line, labelled with the rate, for example "VAT 16%". The flat rate's tax line is now labelled "Tax" instead of the US term "Sales tax", so it shows as "Tax 16%". A total with no tax lines (an older cart or order) still shows as one "Tax" row, and zero tax shows no row.
