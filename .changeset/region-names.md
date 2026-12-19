---
"@dashcommerce/core": patch
---

Shipping zones and hosted checkout now name the regions of Nigeria, Ghana, South Africa, Canada, Australia, India, Brazil, the UAE and Japan, as well as Kenya and the US. Region codes follow ISO 3166-2. Zone regions are now compared as codes, so a zone saved with a name ("Lagos") or a full code ("NG-LA") still matches, and the admin saves new ones as codes. Region names match without accents ("Sao Paulo"), and India's replaced codes map to the current ones.
