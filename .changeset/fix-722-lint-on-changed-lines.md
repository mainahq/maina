---
"@mainahq/core": patch
---

A lint error from Biome or Ruff on a line you didn't change no longer blocks `maina verify` or `maina commit`; it is counted as hidden, like other old problems. Code that doesn't parse still blocks wherever it is, and that now includes Python, where Ruff's syntax errors used to pass as warnings (fixes #722).
