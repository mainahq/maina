---
"@mainahq/core": patch
---

verify: mypy now checks the changed Python files and reports each error at its own file and line. Before, Maina started it without any files, so in a project with no `files` setting it never ran, and its usage text blocked a commit that changed line 1 of a file. If mypy stops before checking anything, the type check is reported as skipped, with the reason.
