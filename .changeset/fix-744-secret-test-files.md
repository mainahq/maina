---
"@mainahq/core": patch
---

The built-in secret check now skips test files in Python, Go, Rust, Java, Kotlin, C#, PHP and Ruby, as it already did for JavaScript and TypeScript, and skips values that only refer to a Home Assistant translation key (#744).
