---
"@mainahq/cli": patch
---

Refuse `maina digest --dogfood` when an existing `docs/dogfood/<yyyy-ww>.md` report records more gate decisions than the current checkout, unless `--force` is passed (fixes #714).
