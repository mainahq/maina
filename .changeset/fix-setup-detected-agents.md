---
"@mainahq/cli": patch
---

Scope `maina setup` instruction files and project MCP targets to the coding agents detected in the host environment or repository (falling back to `AGENTS.md` when none are found), while preserving explicit `--agents` overrides.
