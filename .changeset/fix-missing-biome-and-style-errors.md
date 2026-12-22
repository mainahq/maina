---
"@mainahq/core": patch
---

Skip missing Biome in `runPipeline()` with a clear install notice instead of failing as a syntax error, and treat Biome `format`, `lint/style/*`, and `assist/*` diagnostics as warnings rather than fatal syntax errors in `syntaxGuard` (fixes #715).
