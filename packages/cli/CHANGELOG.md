# @mainahq/cli

## 2.0.0-next.2

### Minor Changes

- fa906ed: Maina now asks first, by default, before it lets an agent install packages (`deps.install`), start a container (`container.run`), change permissions on a whole tree or for everyone (`fs.permissions`), stop a process (`process.stop`) or edit what CI runs (`ci.write`). Installs that only follow the lockfile, such as `npm ci` and `bun install --frozen-lockfile`, stay allowed. Each is its own action class, so a policy can set any of them back to `allow`. An unattended run has nobody to ask, so there they are denied unless the policy allows them.
- 74df0ff: On a machine enrolled in Maina Cloud, an exception your org approved now counts. Until it ends, its action class takes the exception's verdict instead of the org's stricter one, offline too, and in the middle of a `maina run`. It never goes past your own prompt for something that can't be undone, and it never undoes what your policy or the repository's tightened.

  - `maina doctor` lists the exceptions in force and when each ends. It also names the allow rules that no longer allow anything because the org asks about that action or denies it.
  - The machine's inventory says which version of the org's policy it applies.
  - A user or repository policy that spells out an irreversible class the org sets more strictly, such as `deploy: ask` under an org `deny`, no longer makes the whole policy invalid. The org's value wins and `maina doctor` says so, as for every other class.

- b3b71b6: maina's gate now works inside OpenCode. `maina setup` finds OpenCode 1 or 2 and adds a plugin to your OpenCode config that sends every shell command, file edit, fetch and MCP call to the gate before it runs. A deny stops the tool. An ask is a question in OpenCode 2; OpenCode 1 cannot ask, so there it blocks and names the command that allows the action. `maina doctor` reports whether the gate is in place and lists the plugins a repository ships of its own. An agent can no longer change OpenCode's config or plugins without an override, as with the other hosts' hook configs.

### Patch Changes

- 0fcf34c: On a machine enrolled in Maina Cloud, `approval.requested` and `approval.resolved` events name the ask they are about, so an answer can be matched to its request, and a run says whether it came from a plugin, `maina run` or CI. Takes the current Link v1 schemas.
- b3b71b6: Emptying a git hook with a file write is now blocked like deleting it. Before, in Claude Code and Cursor, the gate didn't see that the new content was empty, so it only asked.
- 3fd3069: When a line of the queue for Maina Cloud is damaged on disk, the queue now records which event was lost and why, next to its other gaps. Before, the event disappeared without a local trace, and only the cloud saw that a number was missing.
- 3014995: On an enrolled machine, the inventory now counts Maina's hooks as installed for Codex and Cursor when they came with the Maina plugin, not only when they are in the user's own config.
- 1b9550f: On an enrolled machine, `maina decide` and the MCP server now follow the org's managed policy, as the gate and `maina run` already did. The gate also stops trusting a held policy as soon as the device is enrolled somewhere else.
- 07cbe0f: When one Maina runtime cleans up after a crashed one, it can no longer remove the socket of a runtime that starts at that very moment.
- b948500: On an enrolled machine, a `maina run` whose first review fails now shows on the org's run board as waiting for a decision, and the terminal counts down while it waits.
- 02dcbe6: On a machine enrolled in Maina Cloud, `maina run` exits as soon as its run is over. Before, it could stay for up to 10 seconds, waiting for an answer from the run board that nobody needed any more.
- 7a3fe94: An enrolled device reports each installed agent once a day even when nothing changed, so an agent that is still there can be told from one that was removed.
- 3592f86: Make policy sync more robust.
- Updated dependencies [fa906ed]
- Updated dependencies [74df0ff]
- Updated dependencies [402d5eb]
- Updated dependencies [402d5eb]
- Updated dependencies [d7022e2]
- Updated dependencies [b3b71b6]
  - @mainahq/core@2.0.0-next.2
  - @mainahq/mcp@2.0.0-next.2
  - @mainahq/skills@2.0.0-next.2

## 2.0.0-next.1

### Patch Changes

- d5ad89b: On Windows, the Cursor hooks find the repository again. Cursor sends the workspace as `/c:/Users/...`, which maina took for a folder outside any repository, so it asked about every action and logged none.
- 3a519d9: Record Claude Code's auto mode as `auto` in the decision log instead of `unknown` (fixes #717). No verdict changes: the rules ignore the permission mode.
- 1af0592: `maina commit` and `maina verify --staged` no longer hand deleted files to the checks, so a deletion is not listed as "No such file or directory" ahead of the real problem. A commit that only deletes files still goes through, reported as skipped and without a `Verified-by` trailer.
- bde93dd: Re-point workspace package symlinks inside temporary staged `node_modules` to the staged workspace copy instead of the working tree.
- 09d1dff: On Windows, `maina mcp add` and `maina setup` write MCP entries that Cursor can start when a folder in the path has a space, such as `C:\Users\Jane Doe`. Such folders are written by their short Windows name (`JANEDO~1`), which every host can open.
- 665e68e: `maina` starts on Windows. The v1 preview's command began with `#!/bin/sh`, so the launchers that npm and Bun create on Windows looked for a shell that Windows doesn't have. The command now starts with Node and hands over to Bun when Bun is on PATH, as before. On macOS and Linux, a global install now needs Node on PATH as well as Bun; `bunx @mainahq/cli` still works with Bun alone.
- Updated dependencies [539a4a2]
- Updated dependencies [6ac1b0a]
- Updated dependencies [3a519d9]
- Updated dependencies [1af0592]
- Updated dependencies [1af0592]
- Updated dependencies [1af0592]
- Updated dependencies [1af0592]
- Updated dependencies [1af0592]
- Updated dependencies [1af0592]
  - @mainahq/core@2.0.0-next.1
  - @mainahq/mcp@2.0.0-next.1
  - @mainahq/skills@2.0.0-next.1

## 2.0.0-next.0

### Major Changes

- eaebcd7: One idempotent onboarding flow (FR-INS-4, FR-INS-5). `maina setup` now plans its writes with a pure `planOnboarding(facts, options)` that returns `create`, `merge-region` and `merge-json-key` operations (there is no overwrite), and `applyOps` carries them out through a filesystem port. Re-running setup changes nothing. User files are never overwritten: maina edits only its `<!-- maina-managed -->` region or its `mcpServers.maina` JSON key, backs up the original to `.maina/backups/` before the first edit, and skips (rather than replaces) malformed JSON or containers of the wrong type. An existing `.maina/constitution.md` is kept as-is; `--reset` backs up `.maina/` to regenerate it. Setup now also merges `mcpServers.maina` into `.mcp.json`. `maina init` is a deprecated alias of `maina setup`. The retired agent files (`.clinerules`, `.roo/*`, `.continue/*`, `.amazonq/mcp.json`, `.aider.conf.yml`, `.cursorrules`, `.windsurfrules`, `CONVENTIONS.md`, `GEMINI.md`) are written only with `--legacy-agents`. The CI workflow and `biome.json` that 1.x `init` wrote are no longer generated. New `--plugin` flag: non-interactive mode for host plugins that writes only `.maina/` and managed regions of files that already exist.
- 024d109: Host config merging with correct targets (FR-INS-4, FR-INS-6; fixes P1, P8). Every host config location now comes from one table, `targetsFor(host, scope)`: Claude Code is `<repo>/.mcp.json` (project) and `~/.claude.json` (global), never `settings.json`; Codex honours `$CODEX_HOME`. `maina mcp add` merges maina's entry with a pure `mergeEntry` that keeps every other key (hooks, permissions, other servers) in the file's own layout, edits Codex's TOML as text so comments survive, fails closed on files it cannot parse, and backs the original up once under `.maina/backups/`. `maina mcp remove` plans `uninstall(host, scope)`: it restores the pre-maina bytes exactly when nothing else changed, deletes a file maina created, and otherwise removes only maina's entry. Symlinked configs are written through, not replaced. `maina setup` no longer writes `.claude/settings.json`, and registers maina in the global config of installed hosts that have no project file (Codex, Windsurf, Zed, …). `maina doctor` checks the same targets. `install.sh` is now a thin wrapper: it installs the package and runs `maina setup` (or `maina mcp add` outside a repo), and writes no config itself.
- 7991f58: Skills follow the Agent Skills spec and are rewritten around the v1 flows: `gate`, `verify`, `spec`, `triage` and `graph`. Each `SKILL.md` has only the spec's front matter fields (`name` matching its folder, a `description` of at most 1024 characters that says what the skill does and when to use it, `license`, `compatibility`, `metadata`); `triggers` is gone. Breaking: the 1.x skills (`onboarding`, `verification-workflow`, `code-review`, `tdd`, `plan-writing`, `context-generation`, `wiki-workflow`, `cloud-workflow`) are removed. Skills now ship only through the maina plugins and `.agents/skills`: `maina setup` copies them into `.agents/skills/<name>/SKILL.md` instead of `.maina/skills/`, and never overwrites a skill of the same name that maina did not write (one without `metadata.author: mainahq`), warning instead.

### Minor Changes

- d2273a3: New `maina acp --agent <name>` runs maina as an ACP agent for editors such as Zed and JetBrains IDEs. maina starts the real agent (Claude Code by default, or codex, cursor, gemini or opencode) and passes every message between the editor and the agent through unchanged, except permission requests. The gate answers those first: it rejects what the policy denies and answers `allow_once` for what it allows, so only an `ask` reaches you in the editor, and never with an "always allow" option that would let later calls skip the gate.

  - What the agent asks the editor to do for it (`terminal/create`, `fs/write_text_file`, `fs/read_text_file`) is judged too, so a policy deny holds even when the editor has put the agent in a mode that asks no permission: the agent gets an error and the editor never acts on it.
  - If the editor hangs up, maina stops the agent. If the agent exits, maina closes the editor's side.
  - Each session writes a receipt to `.maina/runs/acp-<id>.json` (sessions, turns, tool calls, files touched, and every permission answer and who gave it) and a permission log next to it.
  - `integrations/acp-registry/maina.json` is the listing for the ACP Registry.

- a2e5151: New `maina run <task>` runs a coding agent on a task in its own worktree, inside maina's OS sandbox. The gate checks what it does against the policy for the run's context. Each run has budgets and gets at most one revision. The policy schema gains a `run` section with `interactive` and `unattended` contexts, and each context has a `deny` list of action classes and `budgets` (`wall_clock_minutes`, `max_tool_calls`). Deny lists add up across layers, and a repo policy can only lower a budget.

  - An unattended run (no terminal, or CI) denies every `ask`. It never merges, releases or publishes: `pr.merge` (new class, for `gh pr merge`), `git.push.protected`, `deploy` and `package.publish` are always denied.
  - A run stops with a report when it goes over a budget. After a second failed review it stops with a "stopped" receipt and opens no PR. Receipts are written to `.maina/runs/<run id>.json`.
  - In a plugin-only agent session, `maina status` says the sandbox is off and prints the `maina run` command that turns it on.

- 538062b: Agent status line: `maina statusline install|remove|preview`. The standalone runtime answers `maina statusline` (and `maina cli statusline`) with one line of at most 80 visible characters: `Maina: on · 1 blocked · 2 asked · 14 allowed · 5 routed ~$0.42 saved · +38ms p95`. It shows `Maina: degraded (…)` when the runtime answers but can't serve, or when the session's last gate decision was degraded. It prints `Maina: off` when no runtime is running, and it never fails. Install and remove own one key, `statusLine`, in a Claude Code settings file (`--scope local|project|user`, `local` by default). They leave every other byte unchanged, back the file up before the first write, and never replace or remove a status line that isn't maina's.
- 7902363: Weekly digest: `maina digest [--week yyyy-ww] [--send] [--card-labels] [--json]`. It reports what the gate did over one ISO week, read from the decision log (`.maina/decisions.db`): blocked, asked and allowed counts, deny and ask rates, overrides, volume per gated event kind and the top blocked action classes. It also prints a short card that is safe to share, with numbers and Maina's own action class names only. Code, paths and repository names never reach the card unless `--card-labels` is given. Nothing is delivered unless you pass `--send` and the new `digest` section of `.maina/config.json` names a channel: an https `webhook.url`, which receives `{ "text": <card> }`, or `email.to` recipients, which get the card through the local `sendmail -t`. Only the card is sent. The metrics and the markdown now live in `@mainahq/core` (`buildDigest`, `renderDigest`, `renderDigestCard`, `deliverDigest`). The repo's dogfood report is a thin caller of them, and a golden test pins its output byte for byte.
- d9c7f1f: Terminal notifications for agent hooks: when the gate asks about an agent's action, or verify on session stop finishes, maina raises a desktop notification in the terminal the agent runs in. In Warp (`TERM_PROGRAM=WarpTerminal`) it uses Warp's documented OSC 777 notification; iTerm2, WezTerm, Ghostty and Windows Terminal get their documented OSC 9 or OSC 777 notification; any other terminal, and tmux or screen, gets nothing. Claude Code receives it as the hook's `terminalSequence`; Codex and Cursor get it on the controlling terminal. Allows, denies and stops with nothing to verify never notify. Set `MAINA_NOTIFY=off` to turn it off. See ADR 0049.
- 1debf32: Local-first retention measurement: agent session starts (Claude Code, Cursor, Codex), the status line, terminal notifications and the weekly digest are noted in `~/.maina/retention.jsonl` on this machine. `maina stats --retention` shows day-7 and day-28 returns and the surface seen last before each return. Nothing leaves the machine unless you opt in to `telemetry.usage` and run `maina stats --retention --share`, which sends only window statuses and per-surface counts (no dates, hosts or paths).
- fcafe35: New `maina cloud` commands enrol this machine with Maina Cloud over Maina Link:

  - `maina cloud enrol` shows a code for a member of your org to approve. The device generates its Ed25519 key on the machine and keeps it owner-only in `~/.maina/link` (or `MAINA_LINK_DIR`). The key is never logged or sent. A CI runner enrols with `maina cloud enrol --ci` and a scoped API token in `MAINA_LINK_CI_TOKEN`.
  - `maina cloud status [--json] [--check]` shows the device, its org and cloud, and its pinned org keys. `--check` buys a token, so a device an admin has revoked shows as revoked straight away.
  - `maina cloud logout` (or `unenrol`) forgets the device key and enrolment on this machine.
  - `maina cloud privacy [--class metadata|names|rich] [--json]` prints every field Link sends at a data class, from the protocol's published `privacy.json`.

  Access tokens last at most 15 minutes, are bound to the device key, and are never stored. A device that is revoked stops using Link until it enrols again. The org keys are pinned at enrolment and change only through a rotation message signed by a key the device already trusts.

  Core exports `cloudBaseUrl(env)`, the `MAINA_CLOUD_URL`-or-hosted base URL that the 1.x client, `maina login` and `maina cloud` all use.

- e9d7dd8: Maina Link event uplink. On an enrolled device the resident runtime queues Link events in an outbox, `~/.maina/link/outbox.log` (or `MAINA_LINK_DIR`), and sends them to the org's cloud in the background, away from the gate path:

  - Each event gets an `eventId`, which the cloud dedupes on, and the device's next sequence number. The sequence doesn't depend on the clock, so clock skew can't reorder or repeat events. The cloud finds a lost event as a gap in the sequence.
  - The outbox is encrypted at rest (AES-256-GCM) with a key derived from the device key, so nothing can read it without that key. `maina cloud logout` deletes it along with the key.
  - The outbox is bounded by count, size and age. At the limit, `run.step` progress events are dropped first. Every drop writes a gap marker that records its sequence numbers, reason and event types, so nothing is lost without a record.
  - Events go out in signed batches with size limits. While the cloud can't be reached, delivery backs off exponentially, up to 5 minutes. When the connection comes back, the backlog is replayed in order. The runtime follows the cloud's `nextExpectedSeq` and resends any gap the cloud reports.
  - Nothing is queued or sent unless the device is enrolled and not revoked. By default only metadata is sent: an event above the org's data class is refused. Repo and branch identifiers are keyed with the org link salt from enrolment.

  With the uplink busy, the gate bench stays far inside its 50 ms p95 budget (`bun run --cwd packages/runtime bench:uplink`).

- 8f5a7b9: Maina Link event producers. On an enrolled device the resident runtime now queues these events in its Link outbox:

  - `decision`: one per gate decision in the decision log. It carries the record's hashes, the decision type, the action taken, the answer's confidence and the latency. The question, its options and the distribution stay on the machine.
  - `inventory`: sent when the runtime starts and again when something changes. There's one per agent CLI on PATH. It carries the agent's version, its MCP server count, whether Maina's hooks are installed (`hooksInstalled: false` when the agent is there but the hooks aren't), how many Maina plugins it has enabled, and the runtime version.

  Core gains observer ports, so the runtime can uplink without core making network calls: `appendDecision`'s `onAppended`, `recordOverride`'s `onOverride` (new `OverrideFact`), and `createSpendLedger`'s `onRecorded`. It also gains `receiptSummary` (a receipt's `sha256:` hash and whether it passed) and `savingsEstimateUsd`. An observer sees a write only after it succeeds, and it can't undo or fail that write. The runtime also has producers for `override`, `receipt` and `spend` events, but no CLI command calls them yet.

  Events are metadata only. Every string a producer sends is a hash, a Maina label or id, a version or a commit sha. Nothing else goes out as it is: a path, a command, a prompt or a name is left out, replaced with `unknown`/`other`, or not sent at all. A property test feeds path-like and command-like values into every field and checks that none of them reaches an event. Nothing is queued on a device that isn't enrolled.

- 35004e0: Managed policy from Maina Cloud. On an enrolled device the resident runtime now pulls the org's policy bundle every minute from `GET /link/v1/policy`. Each pull sends the ETag of the bundle the device holds in `If-None-Match`, so an unchanged bundle comes back as a 304. The runtime applies a bundle only when all of these hold:

  - it matches the published schema
  - it names the device's org
  - the org's pinned policy-bundle key signed it
  - it is valid now
  - it is not older than the bundle already held
  - its policy body validates

  Anything else is refused: a tampered or unsigned bundle, one signed by an unknown key, a downgrade, another org's bundle, or one that isn't valid yet. The last good bundle stays in force and also applies offline. It is kept owner-only in the Link directory, at `policy/bundle.json`. The gate reads it from disk only and verifies it again whenever the file changes, so a cloud outage adds no gate latency. A held bundle that has been edited on disk makes the gate ask.

  The cloud's production signer is dark for now. While it is, the cloud marks bundles unsigned (`keyId: "unsigned"`, an all-zero signature). No pinned key verifies such a bundle, so the runtime refuses it as `unsigned` and keeps its last good bundle (cloud adr/0012 §6).

  Core adds the managed layer, so policy now merges in the order defaults < managed < user < repo (`loadPolicy`'s new optional `managed` argument, `parseManagedLayer`, `activeBudgetDirectives`). On an enrolled machine the managed layer is a floor. A user or repo layer may tighten any action class or run budget the managed layer sets, but never loosen it, and no allow rule turns a class the managed layer holds at `ask` into an allow. A loosening doesn't fail the load: the managed value wins, and the attempt is recorded in `Policy.managed.overridden`. A machine that was never enrolled gets exactly the policy it got before this change.

  The bundle's run budgets bound `maina run`. A `stop` budget directive, meaning an org or team budget was reached for the current day, week or month, makes `maina run` refuse to start. `maina doctor` reports:

  - the managed policy's version and signature state
  - the last refused bundle (an unsigned one included)
  - the budget directives in force
  - every user or repo setting the managed layer overrides

  `maina cloud status` shows the managed policy line. `degrade` directives and the bundle's exceptions are not applied yet.

- af2dc86: Remote approvals in the gate. On a machine enrolled in Maina Cloud, an ask the org's managed policy routes to remote approvers is sent to the org's approvals channel as a device-signed ask. The runtime waits for the answer inside the hook, at most 1.2 s, well below every host's hook timeout. An approval signed by the org's pinned approval-resolution key allows the action and names the approver. A denial denies it and offers no local override. A bad signature, an unreachable cloud or a timeout never allows: the ask resolves to the route's deny or local prompt. While the cloud's signer is not yet live, an unsigned approval never allows: the local prompt stands in. An ask that outlasts the hook stays open and the host shows a line linking to it. A retry of the same action picks up the approver's answer. `approval.requested` and `approval.resolved` events go to the Link uplink. Until the managed policy carries approval routes, every ask stays at the local prompt.
- 8f4c457: Run events and remote control on the run board. On a machine enrolled in Maina Cloud, `maina run` workers and plugin sessions in Claude Code, Codex and Cursor report `run.started`, one `run.step` per gated tool call with the gate's verdict, and `run.finished`, under one run id, as metadata through the resident runtime's Link outbox. A run in CI is a `ci` run. A plugin session start now reaches the resident runtime, which opens the session's run. `maina run` follows the board's control messages: a stop halts the worker and ends the run stopped with a report, and after a failed first review the run waits up to two minutes for the board's revision grant or "stopped with report" before the local rule gives the revision. A run takes one revision at most. A control message acts only when it verifies under the org's pinned link-control key; unsigned messages from a dark signer are ignored, and every message acted on or ignored is recorded in `control.jsonl` in the Link directory. The run's receipt records its source.
- d4a89e6: `maina doctor` v2 (FR-INS-6): doctor now launches every configured maina MCP entry exactly as configured, under the host's minimal GUI environment (the `PATH` a Dock-launched host gets, plus `HOME`), and checks the entry, that the command resolves, the MCP `initialize` handshake, and which maina version answered. Once per repo it checks the root the server resolves, `.maina/policy.json` validity, and the local model (reported as not installed until the model backend ships). A maina entry left in a Claude Code `settings.json` is reported as broken. The machine-readable `hostHealth` report in `--json` gives every failed check a fix command; `--fix` runs the `maina mcp add` ones. Doctor exits 1 when any check fails. The minimal host environment moved to `hosts/host-env.ts`, shared with the real-config e2e matrix. Doctor never executes a repo-controlled command by default: a project-scope entry (`.mcp.json`, `.cursor/mcp.json`, …) is launched only when it matches one of maina's own launcher forms exactly (executable basename and every argument, no `env`, no file inside the repo); any other is reported `skipped` ("project command not recognised as maina's launcher; not executed") with the fix `maina doctor --launch-project`, the new opt-in flag that launches it anyway. User-scope entries launch as before.
- f7788ee: Migration from 1.x (FR-INS-8). `maina setup`, including `--plugin` mode, now finds the MCP entries 1.x left behind (`bunx`/`npx @mainahq/cli --mcp`, pinned or not) in every location maina knows about and fixes them. This covers each host's global and project configs, Claude Code's local scope in `~/.claude.json`, the retired `.roo/`, `.amazonq/` and `.continue/mcpServers/` files, and `.claude/settings*.json`. In a file a host reads, the entry is changed to launch the way maina launches today, and the entry's other fields and the rest of the file stay as they were. In a file no host reads, the entry is removed, and the file is deleted if nothing else is left in it. Before its first edit to a file, maina copies the file to `.maina/backups/` (repository files) or `~/.maina/backups/global/` (files in your home directory). The constitution, custom prompts and databases are never touched. Running setup again changes nothing. Each change is logged and listed in `result.migration`.
- 0a3f241: All telemetry is opt-in, crash reports included (FR-PRIV-1), and `maina privacy` prints what may be sent (FR-PRIV-3). Core resolves one effective collection config (`loadCollectionConfig`, `isChannelEnabled`) for three channels, `crash_reports`, `usage` and `outcome_sharing`, through the injected fs and env ports: everything is off unless the user policy (`~/.maina/policy.json` `telemetry`) or a legacy `~/.maina/config.yml` flag (`errors: true`, `telemetry: true`) opts in; a repo policy can only opt out; `DO_NOT_TRACK=1`, `MAINA_TELEMETRY=0` or `~/.maina/telemetry.json` `{ "optOut": true }` switch everything off; an unreadable or invalid policy counts as off. Every outbound send goes through a new `NetworkPort`. Breaking: `isCliTelemetryOptedOut` is removed; `sendCliErrorReport` needs `{ fs, network }` and sends nothing without a `crash_reports` opt-in; `isErrorReportingEnabled(ctx)`, `isTelemetryEnabled(ctx)`, `reportError` and `trackUsageEvent(ctx, ...)` are async and read through the ports instead of `homedir()`/`node:fs`; `captureUsage`/`captureError` take a `TelemetryContext` (`{ fs, env, root? }`) and `createPosthogClient` reads consent through `fs`; setup telemetry is opted out unless the user opted in to `usage`, and `MAINA_TELEMETRY=1` or a repo `.maina/config.json` `telemetry: true` no longer opt in. New `shareOutcomes`/`buildOutcomeSharePayload` (FR-DEC-7) share a (decision, outcome) pair only with an `outcome_sharing` opt-in, as a closed payload of decision metadata (type, model hash, fixed-option answer, confidence, final action, latency, host) and the outcome label; `validateOutcomeSharePayload` rejects anything else.
- ced60bb: Codex support for the action gate. `emitCodexRules` turns the policy's static shell allow/deny rules into Codex `prefix_rule` entries (deny as `forbidden`, allow as `allow`), sorted and deduplicated so the same rules always give the same file; a rule a prefix cannot express exactly, such as a wildcard allow, is skipped with a comment rather than widened. `maina doctor` now warns when maina's Codex PreToolUse hook sees `apply_patch`, because Codex does not enforce that hook's deny for file edits yet (openai/codex#27833), or when the hook's matcher misses `apply_patch`, which leaves Codex file edits ungated.
- b28689e: Gate messages and recorded overrides (FR-GATE-8, FR-DEC-4). Core adds `formatGateMessage` and `confidenceBand`, which render one line per gate result with the reason, a `high`/`medium`/`low` confidence band and an override hint (`maina allow <decision-id> [--always]`). `evaluateGate` results now report `confidence`, the lowest confidence among the model's `action.risk` answers. Core also adds `recordOverride`, which links an `override` outcome to a logged decision, and `gateSubject`/`recordGateSubject`/`findGateSubject` with the `gate_subject` table (`migrateGateSubjects`), which keep a local record of what each decision was about. `scopedAllowRules` and `rememberOverride` turn that record into kind-scoped allow rules (exact for a path, tool or URL; a command pattern, which also covers extra arguments, for a shell command) and merge them into the user policy (`~/.maina/policy.json`, backed up before the first write). `rememberOverride` never writes a repo policy, and it refuses irreversible actions, final denies, opaque commands and wildcard targets. Also new in core: `userPolicyFile`, `readUserPolicy`, `getDecisionDb` (`.maina/decisions.db`) and `toDbPort`. The CLI adds `maina allow <decision-id> [--always]`, and the resident gate now reads the user policy, so an override remembered with `--always` applies on the next event.
- 8d9e5b8: `maina verify` now checks the whole working tree by default: staged, unstaged and untracked changes against the base branch, so an unsaved-to-index edit with a finding is reported instead of passing silently. `--staged` keeps the old staged-only scope. Findings in untracked files are no longer hidden as pre-existing by the diff-only filter.

  Results are honest: `PipelineResult` gains `status: "passed" | "failed" | "skipped"` and `scope: { kind, files }`. A run is `passed` only when no error findings remain and at least one tool actually ran on a file in scope; an empty scope (or one no tool could check) is `skipped`, never `passed`, and `passed` is `false` for it. The CLI prints the scope, exits 0 on a skip without claiming a pass, and `maina commit` warns on a skip instead of blocking. The JSON output (`--json`, MCP `verify`) includes `status` and `scope`.

- e02ce4e: verify: findings and the review are now triaged through `decide` (#329).

  - Every finding gets a `realProbability` (from `finding.real`). The noise filter drops a finding only when the backend is confident it is noise at the policy's `finding.real` confidence threshold, and shows one that is more likely noise than real one severity lower (`finding.severity`). It no longer drops every rule dismissed more than half the time: with the default 0.8 threshold, a rule dismissed 60% of the time is downgraded, not hidden.
  - `diff.needs_review` decides whether the diff needs the standard-tier AI review: large (over 300 changed lines), wide (over 15 files) or security-sensitive diffs get it without `--deep`; `--deep` still forces it, and a triage that cannot decide runs it too (fails closed).
  - Receipts record the triage decision as `triage: { decisionId, needsReview, confidence }` and each finding's `realProbability`; `verifyReceipt` validates both when present.
  - The AI review now sees the bodies of the functions a diff calls, read from the code graph (`.maina/graph`). Before, it was always given none.

- f6d6870: verify: type and test checks now cover the change's blast radius, read from the code graph (#330).

  - When there is a graph store (`.maina/graph`), the pipeline asks it what the changed files can break: their callers (up to 3 hops), the files those live in, and the tests covering them. The result is on `PipelineResult.blastRadius`.
  - The type checker also runs on those dependent files, so a caller in another workspace project gets checked too. The diff-only filter keeps a type error inside a caller, or on a dependent's import of a changed file, even though that line did not change. Changing a function's signature now fails verify in its callers instead of hiding the errors as pre-existing. Other tools still report on changed lines only.
  - `maina verify --tests` (`runPipeline({ tests: true })`) runs only the affected tests: the graph's covering tests for the change and its callers, plus any changed test file. A failing test is an error finding. Only Bun's runner is supported for now; without it the `tests` report is skipped with a notice.
  - Without a graph store, verify works as it did before.

- 133a1e1: Spec Kit interop. New `maina decide --type <t> [--json]` answers one decision with the gate's layered policy and prints a `{ data, error, meta }` envelope, so a Spec Kit workflow `shell` step can `switch` on `data.verdict` (exit 0 for every verdict; 3 for bad input or policy, 2 when the backend cannot answer). `maina analyze` reads Spec Kit features (`SPECIFY_FEATURE_DIRECTORY`, `.specify/feature.json`, then `specs/<branch>`; `--all` includes `specs/NNN-*`) through core's new `resolveSpecKitFeature` / `listSpecKitFeatures`, and the analyzer parses Spec Kit tasks (`- [ ] T001 [P] [US1] …` across `## Phase N` sections). `integrations/spec-kit/` adds a Spec Kit extension whose `pre_tool_use` event runs the Maina gate (failing closed to `ask`) and a `maina-gate` overlay for the stock `speckit` workflow.
- 3e3dcc5: PR receipt check run and sticky comment v2 (#348).

  - `renderReceiptComment(receipt, { discoveryLine })` turns a receipt into the PR comment markdown: the verify result and scope ("passed N of M checks across F files, changed lines against `base`"), the review triage decision and its confidence, the gate counts and each override, every acceptance criterion with its evidence, the checks, and a link to the full receipt. It is pure and deterministic, and escapes user text so it cannot break the table, inject HTML or @-mention anyone.
  - `publishReceipt({ pr, receipt, auth, http, optIn })` upserts exactly one sticky comment (found by a hidden marker, duplicates folded) and one `maina/receipt` check run on the head commit, both updated in place on every republish. Nothing is requested without `optIn`. With a read-only token (a fork PR) it writes nothing and returns the markdown as a `fallback`; a write refused with 403 falls back the same way.
  - `maina receipt publish --receipt <path> --pr <n> --sha <sha> --opt-in` publishes from the CLI (`GITHUB_TOKEN`, `GITHUB_REPOSITORY`), merging criteria, scope and gate counts from `--context <json>`. On `--read-only` it appends the receipt to `$GITHUB_STEP_SUMMARY`.
  - The verify Action gains `pr-comment` (off by default), `github-token`, `comment-author`, `discovery-line` and `receipt-context` inputs. With `pr-comment: "true"` it builds a receipt for the PR's changes, uploads it as the `maina-receipt` artifact and publishes it. On a fork PR it writes the receipt to the job summary, which the job's own check run shows.

- a653e38: Teammate discovery from PRs and repo policy (#349, FR-RET-4).

  - The PR receipt comment's one-line "Verified by Maina" footer shows by default. A repo turns it off with `"discovery": { "receipt_line": false }` in `.maina/policy.json`; `maina receipt publish` reads it, and `--no-discovery-line` still works. Neither can turn the other's "off" back on. `discoveryLineEnabled({ flag, policy })` is the pure rule, and the policy schema gains the `discovery` section.
  - When `.maina/policy.json` is committed, `maina setup` adds a "Maina for teammates" section to the managed region of each agent instruction file. The agent first runs the read-only `command -v maina`; only when that finds nothing does it run a one-line shell check that prints the install command once per developer (a marker at `~/.maina/install-hint-shown`). So a developer who has Maina's gate is never asked about the marker write.

- 002edeb: An agent can no longer override its own gate. The new irreversible action class `gate.self_override` is denied by default (`DENIED_ACTION_CLASSES`). The gate puts an action in it when an agent runs `maina allow` or a `maina policy` mutation, whether through the bin, `bunx`/`npx`/`pnpm dlx`/`bun x` (`@mainahq/cli` included) or a runtime running maina's entry file. Writing, moving or deleting a maina policy (`.maina/policy*` in the repo or `~/.maina/`) or a host hook config (`.claude/settings*.json`, `.cursor/hooks.json`, `.codex/hooks.json`, `.codex/config.toml`) counts too, including a copy, move, link or `rsync` into `.maina`, `.claude`, `.cursor` or `.codex` that lands on one. A runner's `-p`/`--package` value and `-c` shell string are read too. No allow rule reaches the class. A repo policy cannot loosen it without `explicitly_allow` and the user's confirmation, and a policy that leaves the class out still denies it. `maina allow` now refuses when stdin is not a terminal, unless the user sets `MAINA_ALLOW_NONINTERACTIVE=1` for a script they trust.
- b703e10: `maina digest --dogfood [--commit]`: writes the week that just ended (or `--week yyyy-ww`) as the dogfood report, `docs/dogfood/<yyyy-ww>.md`, from the decision log (`.maina/decisions.db`). The report holds counts and Maina's own labels, never commands or paths. `--commit` then commits that file alone (`git commit -- <file>`, other staged changes stay staged) as `docs: weekly dogfood report <yyyy-ww>`, and does nothing when the committed report is unchanged. It refuses to commit a week with no gate decisions (exit 1), because such a week does not count as a dogfood week. `--commit` without `--dogfood`, and `--dogfood` with `--send`, are rejected (exit 3). `--json` reports `{ week, digest, report: { path, committed } }`.

### Patch Changes

- 7645f6f: Policy confidence thresholds now resolve per backend. `decisions.<type>.thresholds.confidence` is optional in the resolved policy too, and the built-in policy no longer sets it. When it is unset, `confidenceThreshold(policy, type, decision.backend)` picks the default by the backend that answered: `rules` and `heuristic` keep 0.9 for `action.risk` and `diff.sensitive` and 0.8 otherwise; `system1` gets 0 for `action.risk`, because it applies its calibrated thresholds before it answers, and the calibrated `calibration.thresholds[type].confidence` for other types, where `null` (or any value that is not a probability) means never act. Without a `decision.backend`, the default is the built-in threshold, never `system1`'s 0, because the configured backend falls back to the heuristic when no model is installed. The spec analyzer now passes the answering backend too, so its findings use the calibrated threshold. A value set in the policy still wins, so it stays a floor on top of `system1`. A backend can now carry a `calibration` (its calibration file's sha256 plus per-type thresholds), which every `Decision.backend` it answers carries too. That sha is part of the logged `policyHash` and `modelHash`. An uncalibrated backend's `modelHash` does not change. The built-in policy's `policyHash` does, because it no longer lists thresholds.
- 3e34873: Decisions can now carry diagnostics from a model backend. A `BackendAnswer` may include `diagnostics: { calibrated, escalate, truncated, windows, actionClassProbs }`, and `decide` validates it and copies it onto the `Decision`. The contract is numbers only: `calibrated` is the pre-threshold distribution with one probability per option, in option order; `escalate` is the probability that the answer is wrong; `truncated` is a boolean; `windows` is a positive integer; and `actionClassProbs` maps action class ids to probabilities. `decide` drops any other field, and a malformed one is an `invalid_answer`. The decision log stores each field in a new nullable column (`calibrated`, `escalate`, `truncated`, `windows`, `action_class_probs`). `migrateDecisionLog` adds these columns to an existing log without rewriting a row, so the log stays append-only, and rows written before the columns existed read back without diagnostics. When `escalate` reaches the type's cutoff, FP / (FP + FN) from its `error_costs`, `decide` escalates the decision: an `action.risk` answer becomes `ask` and keeps the model's distribution as `diagnostics.calibrated`, and any other type's answer stands but is marked `escalated`. `confidenceThreshold(policy, type, backend, escalated)` is then infinite, so triage, the spec analyzer, tier routing and `maina decide` do not act on it. Promotion and the drift guard now score a record at the calibrated probability of its answer when the log has one, so a thresholded `ask` logged at p = 1 no longer counts as certain. `system1Version` builds a System 1 backend version as `<manifest version>+<model sha12>+<calibration sha12>/<engine>`, which keeps model builds, calibrations and engines apart in `modelHash`.
- 03a04ff: The standalone `maina` runtime can now load the engines the local `system1` model will run on, still as one `bun build --compile` file. onnxruntime-web and the `@huggingface/tokenizers` tokenizer are bundled into it. The native onnxruntime addon is never bundled: a signed model release ships it, and the runtime loads it by path after checking it. A new `maina model-selftest` mode runs a model from a directory once, and CI uses it to run a tiny model inside the compiled runtime on each platform. There is also a Windows on Arm (`windows-arm64`) runtime now. Before this, the Windows launcher found no runtime to download on those machines. When the model ships, it runs natively on macOS (Apple silicon), Linux (glibc) and Windows. On Intel Macs and musl Linux, onnxruntime has no native build, so the model runs on the WebAssembly engine in shadow only, and maina shows a notice saying so (ADR 0050).
- 7ef09ba: verify: the semgrep, trivy, secretlint, sonar-scanner, stryker and diff-cover runners now run the tool path that detection found, including a copy installed only in `<root>/node_modules/.bin`. Before, they ran the bare command name. If a detected tool cannot be started, the runner marks it skipped with a notice (shown by `maina verify` and included in `--json` output). It no longer counts as a pass with zero findings.

  A tool that starts but exits non-zero without leaving any results (for example a failed rules fetch) is also marked skipped with a notice. A non-zero exit that does report findings still counts.

- 2c14fa1: Two verify false positives are fixed. The slop rule `slop/commented-code` no longer flags prose comments as commented-out code just because they contain parentheses, backtick code spans, quotes or words like "if" and "return". A comment line with four or more plain words in a row that does not end in `;`, `{`, `}` or `=>` now counts as prose. `maina commit` also stops warning about scope-less headers that commitlint accepts, such as `build: ...`, `style: ...` and `revert: ...`. The format check now accepts the full `@commitlint/config-conventional` type list.
- 88e493f: Agent hooks now show the gate message for an ask or deny in Claude Code, Codex and Cursor: the verdict, the reason, a confidence band and the override (`maina allow <id> [--always]`), in place of the bare reason. The runtime carries the gate's confidence to the hooks, so a decision with an id is no longer banded `low` for lack of it. A Codex `apply_patch` that blocks names the id of the file decision that blocked it. A decision id that is not a plain token is never offered as a command.
- fb8a957: Quieter, more honest verify tools, and `maina decide` now applies the policy's confidence threshold.

  - secretlint runs only when it would find a config (`.secretlintrc*` or a `secretlint` field in `package.json`, in the repository or a directory above it). Without one secretlint refuses to run, and verify used to print its stack trace as a notice on every run.
  - sonar-scanner runs only when the repository has a `sonar-project.properties`, and no longer passes the `sonar.analysis.mode=issues` preview mode that SonarQube removed in 7.0. A run that leaves no local issues report is now skipped with a notice instead of counting as a pass, and so is a local report it cannot read.
  - diff-cover gets `--json-report - --quiet`. The bare `--json` it used to get was read as `--json-report` with no argument, a usage error on every run.
  - `maina decide` applies the policy's confidence threshold for the decision type, as the gate does. Below it, `action.risk` answers `ask` and any other type answers `unsure`. The JSON envelope gains `threshold` and `belowThreshold`, and the backend's own answer stays in `decisions`. Core exports `confidenceThreshold(policy, type)`, which the gate now uses too.
  - `maina run` removes the sandbox's `maina-sandbox-*` settings temp directory when the run ends.

- 8aff48f: On Windows, the standalone `maina` runtime's hooks now get their gate answer from the resident runtime. Before this, a compiled hook started the runtime with the wrong command, because on Windows bun escapes the `~` in a compiled module's URL (`file:///B:/%7EBUN/...`). The runtime never came up and every hook waited out its 3 s budget. The in-process rules-only fallback then had only 50 ms, too little to load the bash grammar, so every Bash command asked, `rm -rf ~/.claude` included. The status line's host command had the same bug.

  The fallback also has a real budget now on every OS. The runtime gets at most two thirds of a hook's budget, and the fallback starts loading the bash grammar as soon as the runtime has to be started or is slow to answer. So a runtime that does not answer in time still gets a decision from the rules: `rm -rf ~/.claude` is denied, not asked.

- 70b9b25: `maina cloud enrol` now asks Maina Cloud for your org's data class and keeps it. `maina cloud status` and `maina cloud privacy` show that class. If the cloud sends none, the device stays at `metadata`. The vendored Link protocol is re-pinned to the cloud's current manifest. The refusal codes the runtime acts on now come from the protocol's published `refusal.schema.json`.
- 88a0cb0: `maina sync pull` no longer trusts the cloud's prompt `path`: it writes only flat `*.md` file names and refuses absolute paths, `..`, `/` or `\` separators, Windows drive, UNC and device forms, Windows reserved device names (`CON.md`, `NUL.md`, `COM1.md`, ...), `:` and control characters. It also refuses to write through a symlink at the target name, or when `.maina` or `.maina/prompts` resolves outside the repository (nothing is created there). Refused records are listed in the pull summary, with the cloud's path and id escaped so no raw control character reaches the terminal. New core helpers: `promptFileName` (returns a typed `PromptPathError`) and `isPathWithin`.
- fece2bf: `maina acp` now prompts the editor without standing-allow options when a direct terminal or filesystem request evaluates to `ask`, and strips `allow_always` from permission requests the gate cannot parse.
- 218554d: Set a non-zero exit code (`process.exitCode = 1`) when non-JSON `maina commit` aborts (fixes #712).
- 15320f7: Verify staged index contents during `maina commit` when working-tree files differ, linking root and workspace `node_modules` into the temporary worktree and cleaning them up afterwards.
- 69f8188: Refuse `maina digest --dogfood` when an existing `docs/dogfood/<yyyy-ww>.md` report records more gate decisions than the current checkout, unless `--force` is passed (fixes #714).
- d98600e: `maina review --base` now accepts `a..b` and `a...b` ranges by verifying both endpoints and requiring a shared merge-base for three-dot ranges.
- 545fbbc: Drop unconditional default praise in `maina review`, scan added lines for hardcoded secrets and SQL string interpolation, and report `INCOMPLETE` instead of `READY` when neither an AI model nor security scanner ran (fixes #713).
- 23c709d: `maina review` now stops with an error and exit code 3 when its base doesn't exist.
- 32c4215: Ask for confirmation before calling the hosted setup tier, prefer local API keys ahead of the hosted tier, honor telemetry opt-out switches, and document the setup payload on the privacy page.
- 749747a: Scope `maina setup` instruction files and project MCP targets to the coding agents detected in the host environment or repository (falling back to `AGENTS.md` when none are found), while preserving explicit `--agents` overrides.
- b57c775: Clarify the `maina setup` cloud confirmation prompt so it describes sending a repo summary and hashed device ID instead of calling it anonymized.
- 6ac03c6: Use the temporary staged worktree whenever any tracked file has unstaged edits or untracked files are present, and skip non-`node_modules` symlinked directories when linking workspace dependencies.
- 7134216: Move onboarding and host MCP config out of `@mainahq/core` into the CLI (FR-INS-5). The `init` bootstrapper, the `setup` wizard primitives (agent-file writers, stack context, constitution tailoring, setup AI resolution, skills deploy, setup telemetry) and the MCP client registry, launcher detection and `runAdd`/`runRemove`/`runList` now live in `@mainahq/cli` under `src/onboarding` and `src/hosts`. `@mainahq/core` no longer exports `bootstrap`, `buildMainaSection`, `buildMainaEntry`, `MAINA_MCP_KEY`, `detectLauncher`, `isDirectBinary`, `resetLauncherCache`, `buildClientRegistry`, `listClientIds`, `runAdd`, `runRemove`, `runList`, any `setup` export (`resolveSetupAI`, `writeAllAgentFiles`, `writeClaudeSettings`, `writeCursorMcp`, `scanRepo`, `confirmRules`, …) or their types, and drops its `@iarna/toml` dependency; it now exports `detectFileLanguage`. The setup templates are inlined at build time so the bundled CLI no longer reads them from disk. The rule scanners (`scanRepo`, `scanLintConfig`, `scanGitLog`, `scanTreeSitter`) and `confirmRules` were never called by `maina setup` and are deleted.
- 448fa13: Verify engine takes an explicit repository root and an injected environment instead of reading `process.cwd()`/`process.env`. `runPipeline`, `gatherVerificationProof`, `detectSlop`, `syntaxGuard`, `filterIgnoredFiles`, `runSemgrep`, `runTrivy`, `runSecretlint`, `runSonar`, `runMutation`, `runCoverage` and `captureScreenshot` now require the root (`cwd`/`root`); `detectTool(name, root)`, `isToolAvailable(name, root)` and `detectTools(root, languages?)` resolve local binaries from it. `runPipeline`/`runTypecheck` accept `env` for the spawned type checker, including the per-project `tsc -p` path (the CLI and MCP pass their process environment); other runners still inherit the parent environment. `captureScreenshot` runs Playwright from the root. The pipeline's default `.maina` dir now resolves against the root.
- a8b7cc6: Context, AI, config, git, review and receipt modules take an explicit repository root and an injected `EnvPort` instead of reading `process.cwd()`/`process.env`. `getApiKey(env)`, `isHostMode(env)`, `shouldDelegateToHost(env)`, `resolveProvider(config, env)`, `checkAIAvailability(env)` and `outputDelegationRequest(req, env)` read the injected env; `findConfigFile(startDir)`/`loadConfig(startDir)` require the root. `tryAIGenerate`, `generateCommitMessage`, `generatePrSummary`, `generateSpecQuestions`, `generateDesignApproaches`, `generateHldLld`, `reviewCodeQualityWithAI` and `generateWalkthrough` take an `AIContext` (`{ root, env }`); `generate`, `runAIReview`, `generateFixes`, `resolveSetupAI` and `queryWiki` take `root`/`cwd` and `env` in their options, `runTwoStageReview` runs the AI stage only with `ai`, and wiki compile / `bootstrap` need `env` for their AI paths. `assembleContext` requires `repoRoot` and `env` (`MAINA_CLOUD_URL`), and retrieval requires `cwd`. Every git read goes through a `GitPort` (the real adapter spawns git; each function takes the root and an optional port), `getDiffStats` sums locale-independent `--numstat` output, and `buildReceipt`/`detectAgent` require `cwd` + `env` and read the HEAD `Agent:` trailer through the git port. Receipt canonicalization no longer throws internally. The CLI and MCP pass their live process environment at the edge.
- adfa7cb: Telemetry, feedback and benchmark read their environment through an injected `EnvPort` instead of `process.env`. `buildErrorEvent`/`reportError` take `{ env }` in their context (host agent detection), `isCliTelemetryOptedOut(env)` and `sendCliErrorReport`/`buildCliErrorPayload` read opt-out flags, `HOME`, `CI` and `MAINA_CLOUD_URL` from `opts.env`, `createPosthogClient` requires `env` (API key, host, device fingerprint) and `captureUsage(event, env)`/`captureError(event, env)` take it too. `recordFeedbackAsync` and `recordFeedbackWithCompression` take a `FeedbackSyncContext` (`{ env, authDir? }`) for the cloud sync, and `runBenchmark` takes the child `env` explicitly. `getFeedbackDb` and the other DB openers now return a driver-neutral `DbHandle` (`SqliteDatabase`/`SqliteStatement` structural types, Drizzle typed via `drizzle-orm/sqlite-core`), so no public core type names a `bun:*` module; `query`/`prepare` are no longer generic, so narrow rows at the call site. The CLI passes its live process environment at the edge.
- 7049a48: Ship compiled JavaScript and a single version source (FR-INS-1, FR-INS-2). `@mainahq/core` and `@mainahq/mcp` now publish `dist/` (ESM + `.d.ts`) instead of raw TypeScript `src/`, with `main`/`types`/`exports` pointing at the build; deep imports into `src/` no longer resolve (`runWikiLint` is now exported from core instead). The `maina` bin is a compiled, Node-loadable bundle whose header runs it with Bun when it is on PATH, else Node >= 20, so `maina --version` and `--help` work without Bun. `VERSION`, exported from core and generated by `scripts/version-source.ts` from the changeset version, is the only place the CLI, MCP server (`serverInfo.version` was a hardcoded `0.1.0`) and telemetry read the version; cli, core, mcp and skills are now one `fixed` changesets group, and cli/mcp pin their `@mainahq/*` dependencies exactly so an install never pairs a CLI with a newer core. MCP host entries written by a stable CLI install spawn its runtime and entry by absolute path, so GUI-launched hosts no longer need bun on PATH (P2) and unreleased builds no longer write a registry pin that cannot resolve (P3).
- ed793f0: MCP server v2 tool set (FR-MCP-1, FR-MCP-2, FR-MCP-4). The server now registers at most eight tools by default: `verify`, `decide`, `impact`, `context`, `review_triage`, `spec_check`, `receipt` and `status`. Every tool takes an optional absolute `root` plus explicit `files`, `paths` or a `query` (relative paths resolve against the root, never the process working directory; paths outside the root are refused) and answers with a text summary plus structured content in a `{ data, error, meta }` envelope described by an output schema. `verify` now reports each tool's status (`passed`, `failed`, `skipped`) and why a tool was skipped, so MCP clients see skipped-tool notices like `maina verify --json` does (#421). The tool set is chosen with `--tools` or `MAINA_MCP_TOOLS` (comma-separated, `default` for the default set) and applied through the SDK's public `registerTool` only. The DeepWiki-compatible tools (`ask_question`, `read_wiki_structure`, `read_wiki_contents`) are reachable only through that allow-list, and `read_wiki_contents` refuses a page outside the wiki. Removed: the `list_tools` meta-tool, `--all-tools`, `MAINA_MCP_STRICT_TEN`, the private-registry pruning, and the 1.x tools `getContext`, `getConventions`, `reviewCode`, `checkSlop`, `explainModule`, `suggestTests`, `analyzeFeature`, `wikiQuery` and `wikiStatus`. The package API is now `createMcpServer(runtime, { tools })`, `startMcp(runtime, { tools })`, `startServer({ argv, env, cwd })` and `systemRuntime(...)`. `@mainahq/core` exports `hasFullCodeGraphIndex` and `systemFs`.
- ebd2c72: The runtime can now serve the local `system1` model. `maina model pull` downloads the pinned model release once, into the host plugin's data dir or `~/.maina/models`. It checks the hash and signature of every file before it moves the release into place, so a tampered download never reaches the cache. `maina model status` shows the pinned release, whether it verified and which engine runs it. `maina model verify` checks the cached release again. At each start, the resident runtime verifies the cached release again, loads it, and runs one parity fixture through its own path. If any step fails (a tampered file, an artifact it cannot read, an engine that will not load, a parity mismatch, an engine error at run time), `system1` turns itself off for the rest of the session. The runtime then shows the reason once, for example `system1: model 0.3.0 failed verification (model int8: sha256 mismatch); using rules and heuristics`, and the rules and heuristics decide as before. The model also runs in shadow beside the incumbent backend for every type it covers. The runtime never downloads a model on its own. No release is pinned yet, so behaviour does not change until one ships. `@mainahq/core` now exports `SYSTEM1_TYPES` and the `BackendCalibration` type, and the precomputed backend keeps a model's calibration on every decision it answers.
- 6cc567a: Host config edits fail closed on a wrong-typed container (#384). When a config already holds the container key with the other shape, such as `"mcpServers": []` or Continue's legacy object `modelContextProtocolServers`, `setEntry` and `deleteEntry` now report the mismatch and name the offending key. Before, they replaced the user's value with an empty container, or silently did nothing. `@mainahq/skills` is now a dependency of `@mainahq/cli`, so a global install ships the skills `maina setup` deploys. The deployer looks in the CLI's own `node_modules` first (npm's global layout), so a stale separately installed `@mainahq/skills` cannot shadow it, then next to the CLI, and resolves from the CLI's own location, not the user's cwd.
- 999bd04: The published `@mainahq/core` declarations no longer reference drizzle-orm, so a Node TypeScript project with `skipLibCheck: false` can typecheck against them. Before this, `dist/index.d.ts` imported `drizzle-orm/sqlite-core` through `DbHandle`, and drizzle's own declarations failed with TS2307 because they need optional packages such as `gel` and `mysql2`. Core now hands out SQLite stores only as a `DbPort` plus `close`: `openFeedbackStore(mainaDir)` and `openDecisionStore(mainaDir)` return `Result<DbStore>`. `getFeedbackDb`, `getDecisionDb` and the `DbHandle` type are no longer exported. `maina doctor` now closes the feedback database after reading its stats. A test builds the declarations as the release does and typechecks a consumer of them with Node types only.
- ff46f48: A `maina.config.ts` (or `.js`) with one invalid or unknown key no longer resets the whole config to the defaults. The loader now drops only the fields that fail validation, keeps every valid one (your provider and models stay in effect), and reports each dropped field with its path. `loadConfigModule` is now exported from `@mainahq/core` and returns `{ config, errors }` (a module that cannot be imported or read yields the defaults plus a `parse` error instead of being ignored), and the CLI prints a warning on stderr before each command, plus a Config section in `maina doctor` (`configErrors` in `--json`).
- c4d9cca: `maina setup` no longer makes the constitution AI call (host, cloud or BYOK) when `.maina/constitution.md` already exists. Setup keeps an existing constitution (only `--reset` regenerates it), so the generated text was thrown away. Re-runs, including repeated `maina setup --plugin` calls from host plugins, now spend no model quota, and a re-run no longer prints the degraded banner or appends to `.maina/setup.log`. The run reports `aiSource: "skipped"` in its result, the `--ci` JSON stream (`infer` phase `skipped`, reason `constitution_exists`) and setup telemetry, and it counts as neither tailored nor degraded.
- 143a53e: `maina doctor` no longer launches a project-scope `bunx`/`npx @mainahq/cli@X --mcp` entry when the repo ships its own `node_modules/@mainahq/cli` or a project `.npmrc` (in the working directory or any directory up to the repo root): npx resolves a matching local copy in place of the published package, and honours a project `.npmrc` `registry=`, so that entry could run code the repo chose. It is reported `skipped` with the file that caused it and the fix `maina doctor --launch-project`, which launches it anyway.
- d91ecef: `maina setup` now writes package-manager-specific commands into AGENTS.md. pnpm repos get `pnpm install` / `pnpm run test`, and yarn repos get `yarn install` / `yarn run test`. Before this, every package manager other than bun got `npm install` / `npm run`. Scripts go through `yarn run` because `yarn check` is a built-in yarn v1 command. Repos with no JavaScript package manager still get npm commands.
- da33d03: `maina doctor` no longer runs a repo's `bunfig.toml` preload when it launches a configured MCP entry on its own. Bun reads `bunfig.toml` from its cwd, so launching a trusted project entry (`bun <entry> --mcp`, the `maina` shim, `bunx`) or a user-scope entry in the repo ran repo code first. Those launches now start in a fresh empty directory outside the repo; only an entry launched because of `--launch-project` still starts in the repo, as its host would.
- 20b3d5b: Every child process in core now goes through `ProcessPort`. The remaining direct spawns in retrieval, the benchmark runner, traceability, PR-review ingestion, lifecycle hooks, tickets, tool detection, the syntax guard, wiki lint, visual screenshots and the proof test run now each accept an optional port, which defaults to `systemProcess`. The purity allow-list is down to the adapter itself. `runPipeline` takes a `process` option and passes it to the syntax guard, tool detection, every external runner, the type checker and wiki lint. The CLI and MCP now pass `systemProcess` explicitly. `SpawnOptions` gains `stdin`. After a timeout, the system adapter sends SIGTERM and escalates to SIGKILL if the child is still alive after a grace period. Breaking changes: `runWikiLint` is now async, and `TicketOptions.cwd` is required. `systemProcess` and `stripRepoLocalGitEnv` are exported so that the runtime's root probe drops the same repo-local `GIT_*` variables as core.
- 5db8ad7: Policy rules take an optional `exact: true` (in the schema and the generated `schemas/policy.schema.json`): an exact rule matches the whole command, path, URL or `server/tool` name literally, with no `*` globbing, no basename, host or bare tool name match and, for a shell rule, no extra arguments. `scopedAllowRules` now marks every rule it writes as exact, so a shell command remembered with `maina allow <decision-id> --always` no longer also allows the same command with more arguments (`bun test` no longer covers `bun test --anything`). Rules without `exact` keep their pattern semantics, so a wider rule is still a pattern written into the policy by hand. The CLI output labels remembered rules `(exact)`.
- 01c51c4: Agent files, skills and docs now name the v1 MCP tools (#465). `maina setup` renders the tool list in CLAUDE.md, `.cursor/rules/maina.mdc`, `.github/copilot-instructions.md` and `.windsurf/rules/maina.md` from the MCP catalog instead of hand-typing it, so they no longer tell agents to call the retired 1.x tools (`getContext`, `reviewCode`, `checkSlop`, `getConventions`, `explainModule`, `suggestTests`, `analyzeFeature`, `wikiQuery`, `wikiStatus`). The skills point at `context`, `review_triage`, `spec_check`, `verify` and the allow-listed DeepWiki tools. `@mainahq/mcp` adds a dependency-free `@mainahq/mcp/catalog` entry that exports the tool names, one line of guidance per tool (`TOOL_USAGE`), `RETIRED_TOOLS`, `renderToolList` and `findRetiredTools`. In this repo, markdown tool lists sit between `maina:mcp-tools` markers: `bun run docs:tools` renders them, and `bun run docs:check` fails on a stale list or a retired tool name.
- 91ace6e: MCP server hardening (#542): an allow-list that names no known tool now serves an empty `tools/list` (with a stderr notice) instead of answering method-not-found; `maina --mcp` and `maina mcp` log a stray async throw or unhandled rejection on stderr and keep serving instead of exiting (a failure to start stays fatal); a prompt whose render throws answers a `failed` error naming the prompt, like a tool.
- Updated dependencies [e2e7d8d]
- Updated dependencies [a2e5151]
- Updated dependencies [36c17be]
- Updated dependencies [7902363]
- Updated dependencies [1debf32]
- Updated dependencies [d79636f]
- Updated dependencies [7645f6f]
- Updated dependencies [3e34873]
- Updated dependencies [fcafe35]
- Updated dependencies [8f5a7b9]
- Updated dependencies [35004e0]
- Updated dependencies [af2dc86]
- Updated dependencies [3501089]
- Updated dependencies [d5b907f]
- Updated dependencies [aeede59]
- Updated dependencies [7cadc52]
- Updated dependencies [f489b39]
- Updated dependencies [7ef09ba]
- Updated dependencies [42610b5]
- Updated dependencies [2c14fa1]
- Updated dependencies [e89b0c6]
- Updated dependencies [519b5c7]
- Updated dependencies [c068870]
- Updated dependencies [8a722fe]
- Updated dependencies [d048638]
- Updated dependencies [3da2109]
- Updated dependencies [fb8a957]
- Updated dependencies [b364dc1]
- Updated dependencies [8059620]
- Updated dependencies [88a0cb0]
- Updated dependencies [0f29d7b]
- Updated dependencies [d2f7a55]
- Updated dependencies [3557b95]
- Updated dependencies [84ee5f9]
- Updated dependencies [68645df]
- Updated dependencies [9acf368]
- Updated dependencies [6cadc8a]
- Updated dependencies [8cecc5a]
- Updated dependencies [3cb1053]
- Updated dependencies [d6dd995]
- Updated dependencies [782e433]
- Updated dependencies [88b8f13]
- Updated dependencies [52afa68]
- Updated dependencies [d98600e]
- Updated dependencies [545fbbc]
- Updated dependencies [23c709d]
- Updated dependencies [8bfffbf]
- Updated dependencies [e8574a6]
- Updated dependencies [9cbc208]
- Updated dependencies [7134216]
- Updated dependencies [eaebcd7]
- Updated dependencies [3501089]
- Updated dependencies [448fa13]
- Updated dependencies [a8b7cc6]
- Updated dependencies [adfa7cb]
- Updated dependencies [a9fa1ef]
- Updated dependencies [7049a48]
- Updated dependencies [55a0ba4]
- Updated dependencies [8bae80c]
- Updated dependencies [024d109]
- Updated dependencies [92dcd79]
- Updated dependencies [931a377]
- Updated dependencies [c451f12]
- Updated dependencies [b1837b0]
- Updated dependencies [0a3f241]
- Updated dependencies [6dd3249]
- Updated dependencies [eb28ccb]
- Updated dependencies [5c924da]
- Updated dependencies [b28689e]
- Updated dependencies [11d12bd]
- Updated dependencies [433b0b0]
- Updated dependencies [6b44642]
- Updated dependencies [c9146c2]
- Updated dependencies [e66ab71]
- Updated dependencies [8d9e5b8]
- Updated dependencies [e02ce4e]
- Updated dependencies [f6d6870]
- Updated dependencies [3a2fc26]
- Updated dependencies [133a1e1]
- Updated dependencies [94feea0]
- Updated dependencies [ed793f0]
- Updated dependencies [9947703]
- Updated dependencies [a8587ef]
- Updated dependencies [ebd2c72]
- Updated dependencies [284615d]
- Updated dependencies [7991f58]
- Updated dependencies [3e3dcc5]
- Updated dependencies [a653e38]
- Updated dependencies [999bd04]
- Updated dependencies [ff46f48]
- Updated dependencies [5ad5d02]
- Updated dependencies [2dea779]
- Updated dependencies [a746c70]
- Updated dependencies [533eea4]
- Updated dependencies [20b3d5b]
- Updated dependencies [8772f0a]
- Updated dependencies [002edeb]
- Updated dependencies [e3c1b60]
- Updated dependencies [5db8ad7]
- Updated dependencies [2896313]
- Updated dependencies [d0395fd]
- Updated dependencies [2343de2]
- Updated dependencies [01c51c4]
- Updated dependencies [c825f33]
- Updated dependencies [da35161]
- Updated dependencies [f3ffc60]
- Updated dependencies [0d6a38b]
- Updated dependencies [91ace6e]
- Updated dependencies [6d17d2f]
- Updated dependencies [d388ad8]
- Updated dependencies [ae4851a]
- Updated dependencies [f0ae92f]
- Updated dependencies [6b5144f]
- Updated dependencies [13938fb]
- Updated dependencies [1117f49]
- Updated dependencies [9816656]
- Updated dependencies [e697686]
- Updated dependencies [d442d10]
- Updated dependencies [5cc00b1]
  - @mainahq/core@2.0.0-next.0
  - @mainahq/mcp@2.0.0-next.0
  - @mainahq/skills@2.0.0-next.0

## 1.8.1

### Patch Changes

- [#280](https://github.com/mainahq/maina/pull/280) [`ee29a32`](https://github.com/mainahq/maina/commit/ee29a325c78c9719766c9056ccab26759a062aa5) - fix(core,verify,wiki): exclude bundled artifacts from verify and index tiny repos in wiki init ([#207](https://github.com/mainahq/maina/issues/207))

  - **verify**: `maina verify` now skips files inside `dist/`, `build/`, `out/`,
    `node_modules/`, `coverage/`, `target/`, `vendor/` and friends, plus files
    matching common bundler suffixes (`*.min.js`, `*.bundle.js`, `*-bundle.js`,
    `*.chunk.js`, `*.d.ts`, `*.map`). Previously, on a GitHub-Action repo whose
    ncc-bundled `dist/index.js` was committed, the first `maina verify` produced
    ~10k slop findings. Honors a `.maina/ignore` file (gitignore-style) for
    project-local extras.
  - **wiki**: `maina wiki init` on a single-file repo no longer reports `0
articles`. When no entity/architecture article matched, the compiler now
    emits a `wiki/architecture/source-tree.md` fallback that at least lists
    every source file. `state.fileHashes` is also written on small sample-mode
    compiles (no truncation) so `wiki status` shows an honest coverage number
    instead of 0%.

- Updated dependencies [[`ee29a32`](https://github.com/mainahq/maina/commit/ee29a325c78c9719766c9056ccab26759a062aa5)]:
  - @mainahq/core@1.8.1
  - @mainahq/mcp@1.8.1

## 1.8.0

### Minor Changes

- [#221](https://github.com/mainahq/maina/pull/221) [`576ba80`](https://github.com/mainahq/maina/commit/576ba80ff616fa0a43b106e7798dc8bd9885bd2c) - **AI defaults refreshed + cloud timeout fixed.** Two correctness issues caught during post-waves QA:

  - **Model tier defaults** were pinned to Claude Sonnet 4 (May 2025) for both `standard` and `architectural`, which silently downgraded `maina design-review`, `maina learn`, and every architecture-class call to a mid-tier model. Bumped to the current Claude 4.X family: `mechanical` → Haiku 4.5, `standard` → Sonnet 4.6, `architectural` → Opus 4.7. The tiers are now genuinely distinct. Override per-repo with `maina.config.ts`; override the default provider with `MAINA_PROVIDER`.
  - **Cloud setup gateway timeout** was 2 s, but the gateway at `api.mainahq.com/v1/setup` responds in 8–13 s in practice. Every cloud call timed out and fell through to BYOK or degraded — the working middle tier was invisible. Raised the default to 20 s and added `MAINA_CLOUD_TIMEOUT_MS` env override. The per-call `cloudTimeoutMs` option still takes precedence.

- [#223](https://github.com/mainahq/maina/pull/223) [`9ff05c9`](https://github.com/mainahq/maina/commit/9ff05c9a4228316cc254e467c6346e5e7cf5d74f) - **PostHog send path wired end-to-end (feat 054).** Event builders (`buildUsageEvent`, `buildErrorEvent`) and PII scrubbing have existed for months without a caller — users who opted in to `telemetry: true` still sent zero events.

  This PR adds `packages/core/src/telemetry/posthog-client.ts` with `captureUsage`, `captureError`, and `flushTelemetry`. All three are no-ops unless (a) the consent flag in `~/.maina/config.yml` is set AND (b) `MAINA_POSTHOG_API_KEY` is present at build time. OSS forks built without the key get a silent no-op binary — no leaked events to maina's PostHog project.

  Wired three high-value call sites: `maina setup` emits `maina.install`, `maina verify` emits `maina.verify.started` + `maina.verify.completed`, `maina learn` emits `maina.learn.ran`. The remaining five events enumerated in `UsageEventName` (`maina.commit`, `maina.plan`, `maina.wiki.init`, `maina.wiki.query`) land in a follow-up so this PR stays reviewable.

  Commander `postAction` hook awaits `flushTelemetry(2000)` at every command exit so an unreachable PostHog endpoint cannot hang `maina commit` beyond the budget. The SDK is dynamic-imported on the first green-lit capture — startup cost is zero when telemetry is off.

### Patch Changes

- Updated dependencies [[`576ba80`](https://github.com/mainahq/maina/commit/576ba80ff616fa0a43b106e7798dc8bd9885bd2c), [`9ff05c9`](https://github.com/mainahq/maina/commit/9ff05c9a4228316cc254e467c6346e5e7cf5d74f)]:
  - @mainahq/core@1.8.0

## 1.7.0

### Minor Changes

- [`812aa6b`](https://github.com/mainahq/maina/commit/812aa6ba3fc820177bfec083079f02ea52ad51ef) - **Wiki graph as product**

  Ships the four wiki-graph improvements from PRs [#199](https://github.com/mainahq/maina/pull/199)–[#204](https://github.com/mainahq/maina/pull/204) in one release.

  **New in `@mainahq/core`**

  - **Leiden-connected community detection** replaces vanilla Louvain for module boundaries. Same `detectCommunities()` signature, new default `algorithm: "leiden-connected"`. Pass `algorithm: "louvain"` to opt back into the legacy path. Guarantees every community is internally connected and modularity ≥ Louvain on the same graph. Louvain stayed exported as `detectCommunitiesLouvain` for direct access.
  - **`wiki/GRAPH_REPORT.md` + `wiki/.graph-report.json`** emitted on every `compile()`. One-page audit with summary counts, top-20 PageRank, stalest articles, orphan entities, dangling wikilinks, duplicate-name disambiguations. Machine-readable companion for CI.
  - **Self-contained `wiki/graph.html`** — force-directed graph explorer, deterministic layout (seeded PRNG), inline SVG, vanilla-JS controls (search, type filter, click-to-open). Under 300 KB for a 500-node graph. Nodes are `tabindex="0"` with `role="link"` and Enter/Space handlers so keyboard users can navigate.
  - **`exportGraph(graph, articles, format)`** — pure serializer over `KnowledgeGraph` with `"cypher" | "graphml" | "obsidian"`. Cypher is Neo4j 5.x-compatible; GraphML opens in Gephi and yEd; Obsidian returns a directory map with per-node markdown, an index, and a `.obsidian/workspace.json`.
  - **Module article path collisions** are deduped — leiden-connected splitting can derive the same `moduleName` for two distinct communities, and `compile()` now suffixes with the community id on collision so last-write-wins can't silently drop an article.
  - **Obsidian wikilinks** now resolve correctly. Outgoing/Incoming sections and the vault index build their `[[…|label]]` targets via `obsidianFilenameForNode(node)` (minus `.md`) instead of raw `node.id`. Any id that gets sanitised or carries the new 6-char hash suffix — which is _every_ id with a `:` in it, i.e. the common case — now points to a file that actually exists.

  **New in `@mainahq/cli`**

  - **`maina wiki export <format> [--out <path>] [--json]`** — the CLI wrapper. Defaults to `./maina-export-<format>(.<ext>)`. Returns a structured `{ ok, error }` result. Obsidian writes go through a path-traversal guard (absolute paths and `..` rejected) so a malicious future exporter can't escape `outPath`.

### Patch Changes

- Updated dependencies [[`812aa6b`](https://github.com/mainahq/maina/commit/812aa6ba3fc820177bfec083079f02ea52ad51ef)]:
  - @mainahq/core@1.7.0
  - @mainahq/mcp@1.7.0

## 1.6.1

### Patch Changes

- [`99e2e68`](https://github.com/mainahq/maina/commit/99e2e68c470f06e555086e7905817ce07a5b6c80) - **Harden `maina sync pull` + broaden `--debug`**

  Follow-up to [#194](https://github.com/mainahq/maina/issues/194), addresses [#196](https://github.com/mainahq/maina/issues/196).

  - `DEBUG=1` and `NODE_DEBUG=1` are now honoured as aliases for `MAINA_DEBUG=1`. Users naturally reach for the generic env var first.
  - `maina sync pull` now validates each prompt's `path` and `content` before writing to disk. Malformed records are skipped with a per-record reason instead of throwing out of the loop and leaving `@clack/prompts`' spinner monitor to print a generic `"Something went wrong"`. `mkdirSync` failures are caught and surfaced.
  - Empty-team response now shows `log.info("No team prompts yet.")` instead of a misleading `log.success("Pulled 0 prompt(s)")`.
  - Partial success (some records written, some skipped) surfaces a warning with the skipped count + reasons.

- Updated dependencies [[`99e2e68`](https://github.com/mainahq/maina/commit/99e2e68c470f06e555086e7905817ce07a5b6c80)]:
  - @mainahq/core@1.6.1
  - @mainahq/mcp@1.6.1

## 1.6.0

### Minor Changes

- [`d90d126`](https://github.com/mainahq/maina/commit/d90d126231ddaff236e9bb5025f88a9c1057a47e) - **CLI errors & GitHub login**

  - `maina login --github` — sign in with GitHub via device flow, then exchange for a maina token at `/auth/github/exchange`. Fixes the duplicate-account bug where the device flow created UUID+email members while the web flow keyed by `github_id` ([#193](https://github.com/mainahq/maina/issues/193)).
  - Top-level `uncaughtException` / `unhandledRejection` handler prints `err.code` + `err.message` instead of the generic `"Something went wrong"`. Pass `--debug` (or set `MAINA_DEBUG=1`) for the full stack trace ([#192](https://github.com/mainahq/maina/issues/192)).
  - Anonymous CLI crash reporting — fire-and-forget POST to `/v1/cli/errors` with a scrubbed payload (paths → basenames, secrets/emails/IPs redacted). Opt out via `MAINA_TELEMETRY=0`, `DO_NOT_TRACK=1`, or `~/.maina/telemetry.json` `{ "optOut": true }` ([#192](https://github.com/mainahq/maina/issues/192)).
  - `maina sync pull` no longer crashes when the team has no prompts — prints `"No team prompts yet."` instead.
  - `maina team` falls back to the server's `plan_display` label, then to `plan`, then to `"Free"`, so a missing or legacy response never renders `Plan: undefined`.

### Patch Changes

- Updated dependencies [[`d90d126`](https://github.com/mainahq/maina/commit/d90d126231ddaff236e9bb5025f88a9c1057a47e)]:
  - @mainahq/core@1.6.0
  - @mainahq/mcp@1.6.0

## 1.5.1

### Patch Changes

- [`a3b9987`](https://github.com/mainahq/maina/commit/a3b998714aef2e7ca8afed78a6bf2afe2f146553) - fix(feedback): drop auto-generated PR-summary comments during ingest

  `maina feedback ingest` now skips comments whose body starts with one of CodeRabbit's auto-generated summary HTML markers:

  - `<!-- This is an auto-generated comment: summarize by coderabbit.ai -->`
  - `<!-- This is an auto-generated comment: review in progress by coderabbit.ai -->`
  - `<!-- This is an auto-generated comment: skip review by coderabbit.ai -->`

  These issue-level boilerplate comments carry no actionable signal but were being categorised as `security` because their body contains words the keyword classifier picked up — they were dragging the unfiltered categorisation accuracy from ~9/10 down by adding ~10 false-positive `security` rows per session.

  Real review comments that merely _mention_ "auto-generated" (e.g. discussing a rule that fires on generated code) are unaffected — the marker must appear at the start of the body. New `isAutoSummaryComment(body)` helper is exported so other consumers can run the same filter.

  Locked in by 5 new `isAutoSummaryComment` unit tests (each known marker, leading-whitespace tolerance, prose-mention rejection, unrelated HTML rejection, empty/whitespace-only body) + one end-to-end ingest test that verifies a summary boilerplate and a real review comment from the same reviewer ingest as `(skipped: 1, ingested: 1)`.

- Updated dependencies [[`a3b9987`](https://github.com/mainahq/maina/commit/a3b998714aef2e7ca8afed78a6bf2afe2f146553)]:
  - @mainahq/core@1.5.1

## 1.5.0

### Minor Changes

- [#187](https://github.com/mainahq/maina/pull/187) [`9d5e2a7`](https://github.com/mainahq/maina/commit/9d5e2a769c232c02452e38f3da4d7cc9bca2066b) - feat(verify): add doc-claims tool that catches fabricated API signatures in markdown

  New built-in verify tool that runs on changed `.md` / `.mdx` files. It parses
  fenced code blocks for `import` / `require` statements, resolves the module to
  the corresponding workspace package source, and emits a warning when a claimed
  symbol is not actually exported.

  Motivated by issue [#180](https://github.com/mainahq/maina/issues/180): a subagent asked to summarize a package's public API
  returned a narrative that mixed real exports with plausible-looking
  fabrications, and the fabrications shipped to docs (workkit#43, 20+ wrong API
  claims caught only by Copilot post-merge). This gate catches that class of
  slop before the docs ever land.

  v1 is mechanical (no LLM), diff-only, and intentionally scoped: external
  packages are skipped (no `node_modules` walk), member-access claims are not
  validated (requires type info), and `export *` re-exports are treated as
  wildcards. Severity is `warning` so users can tune via the noisy-rules
  preference before promoting to `error` in their constitution.

- [`46bcbc6`](https://github.com/mainahq/maina/commit/46bcbc69f2870c43d92ed3c3a4506491a2129468) - feat(core,cli): ingest external code-review findings as labeled training signal (issue [#185](https://github.com/mainahq/maina/issues/185))

  Adds `maina feedback ingest` plus a new `external_review_findings` table in `.maina/feedback.db`. Pulls review comments from configured reviewers (`copilot-pull-request-reviewer`, `coderabbitai`, plus any `--reviewer <login>`) on open + recently merged PRs and stores them with file/line, reviewer kind, a heuristic category (`api-mismatch`, `signature-drift`, `dead-code`, `security`, `style`, `other`), and the diff hunk that was being reviewed.

  **Why:** across the v1.4.x dogfood loop Copilot caught 30+ accuracy bugs in PRs that `maina commit` had blessed (wrong export names, signature drift, claims about API shape that the source contradicts). Each finding is a **labeled `(input, output)` pair** — input is the diff Maina blessed, output is the bug a reviewer caught. Treating those as training data is more valuable than any hand-coded rule.

  **This is the v1 thin slice:**

  - `external_review_findings` schema + indexes on `(file_path)` and `(pr_repo, pr_number)`, idempotent on `(pr_repo, pr_number, source_id)`.
  - `ingestComments` / `ingestPrReviews` / `insertFinding` / `queryFindings` / `getTopCategoriesByFile` in `@mainahq/core`.
  - Deterministic keyword categoriser (no LLM in the hot path — `other` when nothing matches).
  - `maina feedback ingest [--repo <slug>] [--pr <n>] [--since <days>] [--reviewer <login>] [--json]`.
  - `maina stats` surfaces a "Top external-review categories" section once the table has data.
  - 20 new tests covering categorisation, dedupe, allow-list filtering, DB round-trip, and aggregation.

  **Out of scope (v2):**

  - The RL closure (`maina commit` consults the DB during verify and warns on touched files with prior findings)
  - Per-project policy training (`maina feedback train`)
  - Slop ruleset evolution from accumulated findings
  - LLM-backed reclassification of the `other` bucket
  - Cloud sync of findings

  Storage is **local only** today.

### Patch Changes

- Updated dependencies [[`9d5e2a7`](https://github.com/mainahq/maina/commit/9d5e2a769c232c02452e38f3da4d7cc9bca2066b), [`46bcbc6`](https://github.com/mainahq/maina/commit/46bcbc69f2870c43d92ed3c3a4506491a2129468)]:
  - @mainahq/core@1.5.0

## 1.4.3

### Patch Changes

- [`40de5da`](https://github.com/mainahq/maina/commit/40de5daca11d43e2186a03bd47fc4ab56b0386ab) - fix(mcp): prefer installed maina binary over bunx (avoids cold-start cache races)

  `maina mcp add` now writes the **direct path to the installed `maina` binary** when one is on PATH (e.g. `/Users/x/.bun/bin/maina --mcp`), falling back to `bunx`/`npx` only when the global install is absent.

  **Why:** real Cursor MCP logs against the v1.4.2 entry showed:

  ```
  [error] Resolved, downloaded and extracted [24]
  [error] Unexpected: failed copying files from cache to destination for package drizzle-orm
  [warning] Connection failed: MCP error -32000: Connection closed
  ```

  The previous default — `bunx @mainahq/cli` on every spawn — re-resolved the package each time Cursor (re)connected. Concurrent connection attempts during editor restart raced on `~/.bun/install/cache` and one would error mid-extraction, killing the spawned process before it could complete the MCP handshake. Going through the installed binary path skips the package manager entirely: zero downloads, zero cache, zero race.

  **Fallback chain (each tier resolves to absolute path via `Bun.which`):**

  1. **`maina` binary** — preferred. No package manager spawn.
  2. **`bunx @mainahq/cli@<version> --mcp`** — version-pinned so the bunx cache hits reliably across spawns even on cold start.
  3. **`npx @mainahq/cli@<version> --mcp`** — universally available fallback.
  4. Bare `npx` last-resort fallback so the entry stays syntactically valid on machines without Bun or Node.

  When `mcp add` falls back to a package-manager invocation (no global install present), the CLI prints a one-line tip pointing at `bun install -g @mainahq/cli` so users can opt into the fastest path.

  5 new launcher tests lock in the priority order and the absolute-path contract. All existing apply tests continue to pass under the version-pinned shape.

- Updated dependencies [[`40de5da`](https://github.com/mainahq/maina/commit/40de5daca11d43e2186a03bd47fc4ab56b0386ab)]:
  - @mainahq/core@1.4.3

## 1.4.2

### Patch Changes

- [`19b5119`](https://github.com/mainahq/maina/commit/19b511924e5aaf3ee9c5782a7897b045c1cf5311) - fix(mcp): write absolute launcher path so Cursor / Zed can spawn it

  `maina mcp add` now writes the **resolved absolute path** of `bunx` / `npx` (e.g. `/opt/homebrew/bin/bunx`) into client configs, instead of the bare binary name.

  **Why:** GUI-launched AI clients on macOS (Cursor, Zed, Claude Code app) inherit a stripped PATH that does NOT include `/opt/homebrew/bin` or `~/.bun/bin`. A bare `command: "bunx"` therefore fails with `Connection failed: spawn bunx ENOENT` — even though the binary is installed for the user. Surfaced from real Cursor logs against an entry written by v1.4.1.

  The detector now probes both `bunx` and `npx` via `Bun.which`, prefers the absolute `bunx` path when available, falls back to absolute `npx`, and only emits a bare name as a last-resort fallback when neither resolves on the install machine.

  Five new launcher tests lock in the absolute-path contract and the prefer-bunx-over-npx priority. Existing apply tests still pin to the bare `npx` fallback for snapshot stability.

  This is a strict bug fix on top of v1.4.1 — same `maina mcp add` interface, just produces working entries on real machines.

- Updated dependencies [[`19b5119`](https://github.com/mainahq/maina/commit/19b511924e5aaf3ee9c5782a7897b045c1cf5311)]:
  - @mainahq/core@1.4.2

## 1.4.1

### Patch Changes

- [`a6f425c`](https://github.com/mainahq/maina/commit/a6f425c6fc9a70135dfef76b0c4f44ca863cb756) - fix(mcp): auto-prefer `bunx` over `npx` when Bun is installed

  `maina mcp add` now detects whether [Bun](https://bun.sh) is on the user's PATH at install time and writes `bunx @mainahq/cli --mcp` (5-10× faster startup) when it is, falling back to `npx @mainahq/cli --mcp` (universally available via npm) otherwise.

  Surfaced from real-world dogfooding: a developer's existing entries used `bunx` (faster on their machine), and the v1.4.0 hard-coded `npx` would have regressed their config. Detection at install time fixes this without forcing a launcher choice on users who don't have Bun.

  Implementation:

  - New `packages/core/src/mcp/launcher.ts` with `detectLauncher({ which?, noCache? })` — single-shot `which("bunx")` probe with cache and a test-injectable lookup.
  - `entry.ts` and every client's `buildEntry` (including the wrapper shapes for Continue and Zed) now call the detector.
  - Existing apply tests pin the launcher to `npx` in `beforeEach` so assertions stay stable across CI (no Bun) and developer machines (has Bun). 6 new launcher tests cover detection, fallback, caching, and reset.

- Updated dependencies [[`a6f425c`](https://github.com/mainahq/maina/commit/a6f425c6fc9a70135dfef76b0c4f44ca863cb756)]:
  - @mainahq/core@1.4.1

## 1.4.0

### Minor Changes

- [`1b3741c`](https://github.com/mainahq/maina/commit/1b3741c78b96795077b446a65751f47fab24cfbf) - feat(cli): `maina mcp add/remove/list` across 8 AI clients

  Adds three new top-level commands inspired by `npx @posthog/wizard mcp add`:

  - `maina mcp add` — install the maina MCP server in every detected client's global config
  - `maina mcp remove` — strip the maina entry from every client
  - `maina mcp list` — show install status per client

  Supported clients: **Claude Code, Cursor, Windsurf, Cline, OpenAI Codex CLI, Continue.dev, Gemini CLI, Zed**. Each client's config — JSON for seven of them, TOML for Codex — is parsed, mutated only at the maina entry, and atomically rewritten so all other MCP servers and unrelated config keys are preserved.

  Flags (all subcommands): `--client <list>` (comma-separated; default: auto-detect), `--scope global|project|both` (default: `global`), `--dry-run`, `--json`.

  This is the cross-project counterpart to the setup wizard's per-project install — `maina setup` continues to write `.mcp.json` and `.claude/settings.json` for the current repo, while `maina mcp add` reaches every project at once.

  The Continue.dev integration uses the legacy `~/.continue/config.json#experimental.modelContextProtocolServers` shape; the newer per-server YAML files at `~/.continue/.continue/mcpServers/*.yaml` will land when YAML support is added (tracked as a follow-up).

### Patch Changes

- Updated dependencies [[`1b3741c`](https://github.com/mainahq/maina/commit/1b3741c78b96795077b446a65751f47fab24cfbf)]:
  - @mainahq/core@1.4.0

## 1.3.0

### Minor Changes

- [`4fcf247`](https://github.com/mainahq/maina/commit/4fcf2479cf316403126a13668ee7f1ba1c18de64) - feat(cli): zero-friction setup wizard

  Adds `maina setup`, a one-command onboarding wizard that detects your stack,
  tailors a constitution via host-delegated or cloud AI (anonymous, no API key),
  scaffolds 5 agent instruction files with non-destructive managed regions,
  seeds the codebase wiki, and runs verify to surface a real finding inline —
  all in under 60 seconds.

  - `--ci` mode emits per-phase JSON for automation
  - `--update` re-tailors constitution + agent files for the current stack
  - `--reset` backs up `.maina/` and starts fresh
  - `--agents <list>` scopes which agent files are written
  - `maina configure` is now a deprecated alias for `setup --update` (removed in v1.5)

  Docs: new `getting-started.mdx` features the wizard as the primary CTA. The
  previous `quickstart` page redirects to `/getting-started`. `full-setup` is
  demoted under "Advanced" as the long-form reference. Landing-page hero and
  root `README.md` now lead with `bunx @mainahq/cli@latest setup`.

### Patch Changes

- Updated dependencies [[`4fcf247`](https://github.com/mainahq/maina/commit/4fcf2479cf316403126a13668ee7f1ba1c18de64)]:
  - @mainahq/core@1.3.0
  - @mainahq/mcp@1.3.0

## 1.2.1

### Patch Changes

- [`b9c7c2e`](https://github.com/mainahq/maina/commit/b9c7c2e18faa4e08804b780ff7fcd242a4d0873c) - fix(core): `maina ticket` warns and skips missing labels instead of aborting ([#170](https://github.com/mainahq/maina/issues/170))

  Previously, inferred labels that didn't exist on the target repo would abort `gh issue create` one at a time, forcing users into whack-a-mole. `createTicket` now pre-fetches the repo's labels via `gh label list`, drops any that don't exist, and files the issue with the remainder. Skipped labels are surfaced via `skippedLabels` on the result and the CLI prints a `log.warning`. Pass `--strict-labels` to restore the old abort-on-missing behavior.

- Updated dependencies [[`b9c7c2e`](https://github.com/mainahq/maina/commit/b9c7c2e18faa4e08804b780ff7fcd242a4d0873c)]:
  - @mainahq/core@1.2.1

## 1.2.0

### Minor Changes

- v1.2.0 — 50 issues shipped across 6 milestones:

  **Init & Wiki fixes:**

  - CI workflow uses actual package.json script names and `maina verify`
  - Constitution architecture enriched for monorepos (workspace layout, package names)
  - Wiki reads descriptions from package.json, modules use meaningful names (not cluster-N)
  - MCP getContext output capped at 50K chars to prevent token limit errors
  - MCP responses use `{ data, error, meta }` envelope
  - Builtin secret checker skips test files and test fixture values

  **Onboarding:**

  - New /quickstart page (3 commands, under 60 seconds)
  - MCP install badges for Claude Code, Cursor, Windsurf on hero
  - Build-time stats generator (single source of truth for docs numbers)
  - 5 cookbook pages (CI verify, Claude Code, CodeRabbit, constitution check, Playwright MCP)
  - 4 blog posts (no SDK, no Passmark, no custom search, wiki-is-a-view)

  **Constitution rebuild (derived, not authored):**

  - Import adapters for existing rule files (CLAUDE.md, AGENTS.md, .cursorrules, etc.)
  - Git-log + CI analyzer (commit conventions, hot paths, CI workflows, CODEOWNERS)
  - Lint-config + manifest parsers (biome, eslint, tsconfig, editorconfig, prettier, package.json)
  - Pattern sampler (async style, function style, import style, error handling)
  - Glob-scoped constitution rules via constitution.d/\*.md
  - Interview gap-filler with rejected rules persistence

  **PR comment v2:**

  - Sticky root-comment writer (find-or-create via marker, race-safe)
  - GitHub Checks API integration (success/failure/neutral, annotations, merge gating)
  - Slash command parser (/maina retry, explain, approve)

  **Error reporting & telemetry:**

  - PII and code-content scrubbing library (paths, secrets, emails, IPs, env values)
  - Error ID generation (deterministic 6-char IDs, CLI + MCP surfaces)
  - OSS error reporting (opt-in, consent-gated, PostHog-ready)
  - Cloud error reporting (opt-out, account-linked, user_id/org_id/plan_tier)
  - Usage telemetry (separate consent, anonymous events)

  **MCP & Wiki:**

  - Progressive tool disclosure (list_tools meta-tool, 14 total tools)
  - DeepWiki-compatible MCP server (ask_question, read_wiki_structure, read_wiki_contents)
  - Symbol page templates with Mermaid call graphs + LLM prose
  - SCIP TypeScript ingest (subprocess runner, JSON parser, monorepo tsconfig discovery)
  - Wiki repositioned as "a view of the Context engine"

  **CI & Infra:**

  - Source map generation + release artifact upload
  - Dep bumps (biome 2.4.12, bun-types 1.3.12, knip 6.4.1, lefthook 2.1.6, vite 8.0.8)

  **ADRs:** 17 architecture decision records (0013-0029)

### Patch Changes

- Updated dependencies []:
  - @mainahq/core@1.2.0
  - @mainahq/mcp@1.2.0

## 1.1.5

### Patch Changes

- [`30f4b22`](https://github.com/mainahq/maina/commit/30f4b22a9e60e6ecfb7434adbb463d1df2a5a57a) - Fix: replace workspace:^ with real version ranges for @mainahq/core and @mainahq/mcp dependencies. The workspace protocol was being published to npm literally, making the CLI uninstallable.

- Updated dependencies:
  - @mainahq/core@1.1.5
  - @mainahq/mcp@1.1.5

## 1.1.4

### Patch Changes

- [`f6bebe3`](https://github.com/mainahq/maina/commit/f6bebe38fba3a5e56f758f6cc798d3d4efbab6ac) - Fix MCP server not found: move @mainahq/mcp from devDependencies to dependencies and import by package name instead of relative path. Fixes `maina --mcp` when installed from npm.

## 1.1.2

### Patch Changes

- [`10649d3`](https://github.com/mainahq/maina/commit/10649d3733a38a1530ff3a2eb09a6123455fe84d) - Post-release fixes: Orama search, wiki-aware commands, 12-tool support, install script, delegation output suppression, cloud sync fix, non-interactive mode.

## 1.1.1

### Patch Changes

- [#73](https://github.com/mainahq/maina/pull/73) [`331c58d`](https://github.com/mainahq/maina/commit/331c58d6287658934d8b434dffa5fab88a6db06e) - Post-release fixes: MCP stdout fix, 12-tool support, install script, CI test fixes, docs updates.

## 1.1.0

### Minor Changes

- [`95e8d0b`](https://github.com/mainahq/maina/commit/95e8d0b47a94e3e9a4775b00afbb114c9a6740ae) - Connect MCP tool results to cache and feedback systems (round-trip flywheel). Every MCP tool call now feeds into cache for instant replay, feedback for prompt evolution, and stats for dashboard tracking. Adds implicit accept/reject signals from commit success and tool re-runs.

- [`3ae23de`](https://github.com/mainahq/maina/commit/3ae23de520dcfe6c75b5ffbe70d11af87c40ec99) - Wiki: Codebase Knowledge Compiler (v1.2.0)

  Adds a persistent, compounding knowledge layer that compiles code, plans, specs, ADRs, and workflow traces into interlinked wiki articles.

  **New Commands:** `wiki init`, `wiki compile`, `wiki query`, `wiki status`, `wiki lint`, `wiki ingest`, `setup`

  **New MCP Tools:** `wikiQuery`, `wikiStatus` (10 total)

  **Core Features:**

  - Knowledge graph with 11 edge types, Louvain community detection, PageRank scoring
  - Template-based + optional LLM compilation (`--ai` flag)
  - Context Engine Layer 5 (12% token budget) — wiki loaded automatically into every AI call
  - 9 wiki lint checks including spec drift, decision violations, missing rationale, contradictions
  - RL signals: Ebbinghaus decay with type-specific half-lives, prompt effectiveness tracking
  - Post-commit incremental compilation hook
  - Workflow wiki_refs tracking

  **Integration:**

  - `doctor` shows wiki health + MCP configuration status
  - `pr` includes wiki coverage delta
  - `stats` shows wiki metrics
  - `explain` draws from wiki with `--save` support
  - `learn` shows wiki effectiveness report
  - Verify pipeline includes wiki-lint (12+ tools)

  **Onboarding Fixes:**

  - Fixed MCP stdout corruption (delegation → stderr)
  - `.mcp.json` uses `bunx`/`npx` instead of bare `maina`
  - Auto-generates `.claude/settings.json` for Claude Code MCP discovery
  - Updated CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules with all 38+ commands
  - New `maina setup` guided onboarding with environment detection

## 1.0.3

### Patch Changes

- Graceful AI failure messages, built-in verify checks (7 checks without external linters), merge maina sections into existing agent files, and AI status in maina doctor.

## 1.0.2

### Patch Changes

- Enrich constitution generation with project context: package.json scripts, build tool, monorepo detection, conventions (commitlint, strict TS, CI, Docker, git hooks), and verification commands.

## 1.0.1

### Patch Changes

- [`f96460e`](https://github.com/mainahq/maina/commit/f96460ecf95ca9ac84038c0713d65604956e82a2) - AI-driven interactive init with API key setup, project-aware tool detection, MCP/agent file generation, landing page light mode, and Mermaid workflow diagrams.

## 1.0.0

### Major Changes

- v1.0.0: Production release. Org migration to mainahq, community infrastructure (CONTRIBUTING.md, issue templates, CODEOWNERS), brainstorm --no-interactive fix, Show HN launch.

## 0.7.0

### Minor Changes

- v0.7.0: RL flywheel — daily audit workflow, cloud feedback endpoints, `maina learn --cloud`, feedback sync module. Adds `postFeedbackBatch` and `getFeedbackImprovements` to CloudClient.

## 0.6.0

### Minor Changes

- [#53](https://github.com/mainahq/maina/pull/53) [`af6294a`](https://github.com/mainahq/maina/commit/af6294a394d35cac71853787028457b1858e01e9) - v0.6.0 cloud verification

  - Cloud verification via `--cloud` flag for offloading verify runs
  - Shared type exports between CLI and core packages
  - Cloud client methods: submitVerify, getVerifyStatus, getVerifyResult
  - Default cloud URL updated to api.mainahq.com
  - Fixed snake_case API response mapping to camelCase types

## 0.5.0

### Minor Changes

- [`c978eff`](https://github.com/mainahq/maina/commit/c978eff517e566a02bb27aa2190f8bceb77bfa7e) - v0.5.0 release

  - Built-in typecheck, consistency check, 0-tools warning, Biome auto-config
  - --json flag on all commands, exit codes, GitHub Action
  - PHP support, per-file language detection, ZAP DAST, Lighthouse
  - Cloud API client, OAuth device flow, team sync, cross-repo ticketing
  - Post-workflow RL trace analysis, --auto flags

## 0.4.0

### Minor Changes

- v0.5.0 — Cloud client, built-in verify, PHP, ZAP, Lighthouse, --json, GitHub Action

  **v0.3.x Hardening:**

  - Built-in typecheck (tsc --noEmit) and cross-function consistency check in verify
  - 0-tools warning, Biome auto-config in maina init
  - --auto flags for maina spec and maina design
  - Post-workflow RL trace analysis

  **v0.4.0 Polish + CI:**

  - --json flag on all commands with exit codes (0/1/2/3)
  - mainahq/verify-action GitHub Action
  - PHP language profile (PHPStan, Psalm)
  - Per-file language detection for polyglot repos
  - ZAP DAST and Lighthouse integration

  **v0.5.0 Cloud Client:**

  - Cloud API client with auth, retries, Result<T, E>
  - maina login/logout (GitHub OAuth device flow)
  - maina sync push/pull (team prompt sync)
  - maina team (team management)
  - Cross-repo ticketing with maina ticket --repo

## 0.3.0

### Minor Changes

- [`e5a82ae`](https://github.com/mainahq/maina/commit/e5a82aedb0fb61d95758d5465c424a8cff3e9e8e) - v0.3.0 — AI delegation, brainstorm command, enterprise languages.

  - Structured AI delegation protocol (`---MAINA_AI_REQUEST---`) for Claude Code, Codex, OpenCode
  - `maina brainstorm` — interactive idea exploration that generates structured GitHub issues
  - C#/.NET support — dotnet format, .sln/.csproj detection
  - Java/Kotlin support — Checkstyle, pom.xml/build.gradle detection
  - 6 languages, 16 tools, 25 commands, 1017+ tests

## 0.2.2

### Patch Changes

- [`6532845`](https://github.com/mainahq/maina/commit/65328455596b1f26396a1254011916060cdb77bf) - Fix npm install — move bundled workspace deps to devDependencies in CLI, use fixed version in MCP.

## 0.2.1

### Patch Changes

- [`570d0e5`](https://github.com/mainahq/maina/commit/570d0e5c8cb383d566c5901bbe3db98a40fbdf59) - Fix workspace:\* dependencies not resolving on npm install. Changed to workspace:^ so changesets replaces them with ^version during publish.

- Updated dependencies [[`570d0e5`](https://github.com/mainahq/maina/commit/570d0e5c8cb383d566c5901bbe3db98a40fbdf59)]:
  - @mainahq/mcp@0.2.1

## 0.2.0

### Minor Changes

- [`59fcf84`](https://github.com/mainahq/maina/commit/59fcf844638af24ef25e849712397ff5b4b69095) - Initial release of Maina — verification-first developer OS.

  - 24 CLI commands, 8 MCP tools, 5 cross-platform skills
  - 12-tool verify pipeline (Biome, Semgrep, Trivy, Secretlint, SonarQube, Stryker, diff-cover, AI review, slop detection, visual regression)
  - Multi-language support: TypeScript, Python, Go, Rust
  - Context Engine: 4-layer retrieval with PageRank relevance
  - Prompt Engine: constitution + A/B testing + feedback-driven evolution
  - Workflow context forwarding between lifecycle steps
  - Background RL feedback with post-workflow self-improvement loop
  - Visual verification with Playwright screenshots
  - Unified host delegation for Claude Code, Codex, OpenCode
  - Verification proof artifacts in PR body
  - 990 tests

### Patch Changes

- Updated dependencies [[`59fcf84`](https://github.com/mainahq/maina/commit/59fcf844638af24ef25e849712397ff5b4b69095)]:
  - @mainahq/core@0.2.0
  - @mainahq/mcp@0.2.0
