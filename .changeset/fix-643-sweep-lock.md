---
"@mainahq/cli": patch
---

When one Maina runtime cleans up after a crashed one, it can no longer remove the socket of a runtime that starts at that very moment.
