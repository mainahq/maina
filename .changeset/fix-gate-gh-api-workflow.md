---
"@mainahq/core": patch
---

Classify `gh api` deletions of protected branch refs as `git.push.force`, and `gh workflow run` / `gh api` workflow dispatches or release creations as `package.publish` / `deploy`.
