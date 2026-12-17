---
"@dashcommerce/core": patch
---

Refunds on Stripe Connect vendor orders now come out of the vendor's balance. A vendor order is a destination charge, so the vendor holds the money and the platform holds its fee. The refund now reverses that transfer and returns the platform fee in the same proportion, so a full refund leaves both sides where they started. Before this, Stripe took the whole refund from the platform's balance and the vendor kept their share.

Core asks Stripe whether the payment went to a vendor, so this also applies to orders placed before the upgrade. Orders without a vendor are refunded as before.
