---
"@mainahq/core": patch
---

Protect `.maina/decisions.db` (and its `-wal`/`-shm` sidecars) under `gate.self_override`, and classify `truncate` file targets so deleting, moving, truncating, or overwriting the decision log is denied.
