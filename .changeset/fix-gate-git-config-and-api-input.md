---
"@mainahq/core": patch
---

Check dotted URL credential helpers (`credential.<url>.helper`), additional git external program settings (`diff.<name>.command`, `diff.<name>.textconv`, `filter.<name>.clean`, `merge.<name>.driver`), and `gh api -X PATCH` calls using `--input` against protected branches in the gate.
