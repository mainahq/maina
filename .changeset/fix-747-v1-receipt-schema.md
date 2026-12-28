---
"@mainahq/core": patch
---

Align v1 receipt serialization and verification with the published `v1.json` receipt schema by omitting non-v1 `triage` and `realProbability` fields and rejecting unexpected properties (fixes #747).
