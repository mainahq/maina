---
"@mainahq/cli": patch
---

Without Bun on PATH, `maina` now stops with "Maina needs Bun 1.0 or later" instead of crashing part way (or reporting a clean result it never checked). `--version` and `--help` still work under Node. The install page and npm readme now say to install Bun first.
