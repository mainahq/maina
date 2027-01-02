---
"@mainahq/cli": patch
---

On a machine enrolled in Maina Cloud, `approval.requested` and `approval.resolved` events name the ask they are about, so an answer can be matched to its request, and a run says whether it came from a plugin, `maina run` or CI. Takes the current Link v1 schemas.
