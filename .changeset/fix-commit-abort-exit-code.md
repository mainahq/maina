---
"@mainahq/cli": patch
---

Set a non-zero exit code (`process.exitCode = 1`) when non-JSON `maina commit` aborts (fixes #712).
