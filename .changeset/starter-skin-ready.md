---
"@dashcommerce/starter": patch
---

Get the starter ready for skins.

- Hero slides have a **Layout** field: Auto (full width with an image or video, side by side otherwise), Full width (text over the background) or Side by side (text left, the slide's own image or video in a panel right; the featured product when there's no media). Existing stores get the field on the next `bun run seed`; until then every slide behaves as Auto, which matches the old behaviour.
- Product, category, tag, related and featured image boxes render drawn placeholder art when a product has no photo; it stays hidden in the default theme and a skin shows it.
- The hero slider no longer auto-advances for visitors who prefer reduced motion; dots and arrow keys still work.
