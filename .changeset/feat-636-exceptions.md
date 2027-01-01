---
"@mainahq/core": minor
"@mainahq/cli": minor
---

On a machine enrolled in Maina Cloud, an exception your org approved now counts. Until it ends, its action class takes the exception's verdict instead of the org's stricter one, offline too, and in the middle of a `maina run`. It never goes past your own prompt for something that can't be undone, and it never undoes what your policy or the repository's tightened.

- `maina doctor` lists the exceptions in force and when each ends. It also names the allow rules that no longer allow anything because the org asks first for that action.
- The machine's inventory says which version of the org's policy it applies.
