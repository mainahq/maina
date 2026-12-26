---
"@mainahq/core": patch
---

A receipt lists only the problems `maina verify` shows for the change. Before, a failed receipt could also list old errors in files the change didn't touch, with the full path on the author's machine, and an old error could mark its check failed on a passing receipt. Paths inside the repo are now always relative to it (#729).
