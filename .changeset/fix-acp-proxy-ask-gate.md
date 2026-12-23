---
"@mainahq/cli": patch
---

`maina acp` now prompts the editor without standing-allow options when a direct terminal or filesystem request evaluates to `ask`, and strips `allow_always` from permission requests the gate cannot parse.
