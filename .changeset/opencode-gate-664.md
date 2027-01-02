---
"@mainahq/core": minor
"@mainahq/cli": minor
---

maina's gate now works inside OpenCode. `maina setup` finds OpenCode 1 or 2 and adds a plugin to your OpenCode config that sends every shell command, file edit, fetch and MCP call to the gate before it runs. A deny stops the tool. An ask is a question in OpenCode 2; OpenCode 1 cannot ask, so there it blocks and names the command that allows the action. `maina doctor` reports whether the gate is in place and lists the plugins a repository ships of its own. An agent can no longer change OpenCode's config or plugins without an override, as with the other hosts' hook configs.
