---
"@mainahq/core": patch
---

Write `.maina/.gitignore` during `scaffold()` to ignore local runtime/wiki state files (`feedback.db`, `workflow/`, `wiki/.state.json`, `wiki/graph.html`, etc.), and exclude Maina-managed setup/runtime files from the verify syntax guard so committing `maina setup` outputs passes (fixes #711).
