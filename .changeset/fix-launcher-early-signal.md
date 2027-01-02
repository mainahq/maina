---
"@mainahq/cli": patch
---

Stopping `maina` right as it starts no longer leaves its command running in the background. On Node before 22.15, a signal that arrived just after the command was started ended only the launcher.
