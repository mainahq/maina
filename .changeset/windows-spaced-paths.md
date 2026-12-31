---
"@mainahq/cli": patch
---

On Windows, `maina mcp add` and `maina setup` write MCP entries that Cursor can start when a folder in the path has a space, such as `C:\Users\Jane Doe`. Such folders are written by their short Windows name (`JANEDO~1`), which every host can open.
