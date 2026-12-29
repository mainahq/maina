---
"@mainahq/core": patch
---

Skip Biome's default lint rules in `syntaxGuard` when no project config (`biome.json`, `biome.jsonc`, `.biome.json`, `.biome.jsonc`) applies from the changed file's folder up to the repo root (#721), and treat non-zero Biome exits without valid JSON diagnostics as tool failures instead of passing (#752).
