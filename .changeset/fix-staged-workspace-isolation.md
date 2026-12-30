---
"@mainahq/cli": patch
---

Use the temporary staged worktree whenever any tracked file has unstaged edits or untracked files are present, and skip non-`node_modules` symlinked directories when linking workspace dependencies.
