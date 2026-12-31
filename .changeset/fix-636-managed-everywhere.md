---
"@mainahq/cli": patch
---

On an enrolled machine, `maina decide` and the MCP server now follow the org's managed policy, as the gate and `maina run` already did. The gate also stops trusting a held policy as soon as the device is enrolled somewhere else.
