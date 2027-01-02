---
"@mainahq/core": minor
"@mainahq/cli": minor
---

On a machine enrolled in Maina Cloud, an exception your org approved now counts. Until it ends, its action class takes the exception's verdict instead of the org's stricter one, offline too, and in the middle of a `maina run`. It never goes past your own prompt for something that can't be undone, and it never undoes what your policy or the repository's tightened.

- `maina doctor` lists the exceptions in force and when each ends. It also names the allow rules that no longer allow anything because the org asks about that action or denies it.
- The machine's inventory says which version of the org's policy it applies.
- A user or repository policy that spells out an irreversible class the org sets more strictly, such as `deploy: ask` under an org `deny`, no longer makes the whole policy invalid. The org's value wins and `maina doctor` says so, as for every other class.
