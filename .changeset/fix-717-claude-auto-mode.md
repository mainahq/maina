---
"@mainahq/core": patch
"@mainahq/cli": patch
---

Record Claude Code's auto mode as `auto` in the decision log instead of `unknown` (fixes #717). No verdict changes: the rules ignore the permission mode.
