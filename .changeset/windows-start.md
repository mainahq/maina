---
"@mainahq/cli": patch
---

`maina` starts on Windows. The v1 preview's command began with `#!/bin/sh`, so the launchers that npm and Bun create on Windows looked for a shell that Windows doesn't have. The command now starts with Node and hands over to Bun when Bun is on PATH, as before. On macOS and Linux, a global install now needs Node on PATH as well as Bun; `bunx @mainahq/cli` still works with Bun alone.
