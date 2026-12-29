---
"@mainahq/cli": patch
---

Verify staged index contents during `maina commit` when working-tree files differ, linking root and workspace `node_modules` into the temporary worktree and cleaning them up afterwards.
