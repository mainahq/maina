---
"@mainahq/core": patch
"@mainahq/cli": patch
---

`maina commit` and `maina verify --staged` no longer hand deleted files to the checks, so a deletion is not listed as "No such file or directory" ahead of the real problem. A commit that only deletes files still goes through, reported as skipped and without a `Verified-by` trailer.
