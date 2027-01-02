---
"@mainahq/cli": patch
---

Emptying a git hook with a file write is now blocked like deleting it. Before, in Claude Code and Cursor, the gate didn't see that the new content was empty, so it only asked.
