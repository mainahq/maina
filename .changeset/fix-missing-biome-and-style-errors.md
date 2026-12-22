---
"@mainahq/core": patch
---

When Biome cannot start, fall back to Bun's native parser for JS/TS files and report non-TS/unparsed runs as `skipped` (never `passed`, omitting `Verified-by`) when no parser or typechecker ran; report the actual spawn failure reason and only list checks that ran in the notice; treat Biome `format`, `lint/style/*`, and `assist/*` diagnostics as warnings rather than syntax errors (fixes #715).
