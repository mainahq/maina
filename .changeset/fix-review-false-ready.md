---
"@mainahq/core": patch
"@mainahq/cli": patch
---

Drop unconditional default praise in `maina review`, scan added lines for hardcoded secrets and SQL string interpolation, and report `INCOMPLETE` instead of `READY` when neither an AI model nor security scanner ran (fixes #713).
