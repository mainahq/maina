---
"@mainahq/cli": patch
"@mainahq/core": patch
---

`maina review --base` now accepts `a..b` and `a...b` ranges by verifying both endpoints and requiring a shared merge-base for three-dot ranges.
