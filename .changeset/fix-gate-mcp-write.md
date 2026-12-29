---
"@mainahq/core": patch
---

Require confirmation (`mcp.write`) for non-read tools from connected MCP servers unless explicitly allowed by rule, while keeping clear read-only/browsing tools and Maina's own server tools (`maina` and `plugin_maina_maina`) allowed.
