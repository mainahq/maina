---
"@mainahq/skills": patch
---

The packaged skills now match what the tools do.

- **gate:** an ask is approved at the host's prompt, not by saying yes in chat. The skill says when a blocked call stays blocked, what the user can run instead, and uses reversible alternatives such as `git stash` in its example.
- **triage:** a `review_triage` pass means its pattern checks found nothing. The skill now has the agent review the diff itself in two stages and confirm each finding with a trace or a test, and no longer teaches `decide` questions that return `unsupported`.
- **spec:** `maina plan` and `maina spec` are run with `--no-interactive`, and the generated stubs are placeholders to replace with real tests.
- **verify:** a run status of `skipped` is not a pass, tests are not weakened to get one, and the agent stops after two failed fixes.
