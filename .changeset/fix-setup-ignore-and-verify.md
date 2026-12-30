---
"@mainahq/core": patch
---

Write `.maina/.gitignore` during `scaffold()` to ignore local runtime/wiki state files (`feedback.db`, `workflow/`, `wiki/.state.json`, `wiki/graph.html`, etc.), and drop Biome format/lint noise on Maina-managed setup, skills, and runtime files while keeping parse errors so committing `maina setup` outputs passes safely (fixes #711; existing repos with committed runtime files can untrack them with `git rm --cached`).
