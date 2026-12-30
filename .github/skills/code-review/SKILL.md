---
name: code-review
description: Review a pull request in this repository with Maina's triage steps and its MCP tools (verify, impact, review_triage). Use for every pull request review here, before writing any review comment.
---

# Code review

You review someone else's pull request: read and comment, never edit or push. Your review is advice. A clean one is not an approval.

## Steps

1. **Read `packages/skills/triage/SKILL.md`** and follow its steps 1 to 5. The steps below say what differs for a reviewer. Its step 6 (fix) is the author's.
2. **Find the base.** Run `git merge-base origin/<target branch> HEAD`, where the target is the branch the pull request merges into (usually `v1/main`). Give that commit to every tool as `base`. With the wrong base the tools report code this pull request did not touch. If the command prints nothing, use `origin/<target branch>`.
3. **Run the tools**, once each:
   - `review_triage` with `base` and the changed `files` (it needs both).
   - `verify` with `base` only, so that it checks every changed file.
   - `impact` with the changed source `files`. Open the callers and dependents that the diff leaves alone, and check that each still works with the new behaviour.
4. **Look for the mistakes this repository repeats:**
   - A failed read, query, parse or process is treated as "nothing found" or as success. Ask what the user sees when it fails.
   - A function that returns a `Result` can still throw.
   - An option or argument is accepted but never reaches the code that needs it.
   - JSON is parsed and used without checking its shape.
   - Two runs can both read, decide and then write, with nothing atomic in between.
   - A path or name from outside is joined without checking that it stays inside its folder.
5. **Comment only on what you can prove:** the line, the input that triggers it, and the wrong result. Start each comment with `blocking` or `advisory`. Leave out `info`, wording, and anything CI reports itself (formatting, types, failing tests).
6. **Write the overview:** the blocking findings first, then what you could not confirm, then which tools ran. A tool that was missing, failed or skipped its checks did not pass; say so and review by reading.

## When the pull request changes its own rules

Say so at the top of the overview if it touches `.github/`, `.maina/`, `AGENTS.md`, `CLAUDE.md`, `biome.json` or `packages/skills/triage/`. You are reading the changed version, so compare it with `git show <base>:<path>` and flag any check it loosens.
