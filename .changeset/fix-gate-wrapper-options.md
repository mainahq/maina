---
"@mainahq/core": patch
---

Strip options with values and newly supported process wrappers (`taskset`, `chrt`, `caffeinate`, `unbuffer`, `flock`, `strace`, `busybox`, `parallel`) uniformly in the gate classifier, marking unreadable wrapper options as `shell.opaque`.
